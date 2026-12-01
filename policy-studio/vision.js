'use strict';
const Vision = (() => {
  const prefix = 'lorvan-vision-asset:',
    cache = new Map();
  const fallbackKeys = { image: 'camera_frame', sample: 'part_template' };
  function asset(args, slot) {
    const key = args[slot];
    if (key === fallbackKeys[slot]) {
      const view = VISION_SAMPLES[args.camera];
      return {
        url: slot === 'image' ? view.frame : view.parts[args.part].image,
        name:
          slot === 'image'
            ? Policy.label('camera', args.camera) + ' · 시뮬레이션'
            : Policy.label('part', args.part) + ' · 기본 샘플',
      };
    }
    try {
      const obj = JSON.parse(localStorage.getItem(prefix + key));
      if (obj?.url?.startsWith('data:image/jpeg;base64,')) return obj;
    } catch {}
    return null;
  }
  function decode(url) {
    const img = new Image();
    img.src = url;
    return img.decode().then(() => img);
  }
  function surface(img, width, height) {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return c;
  }
  async function store(file) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
      throw Error('PNG, JPEG, WebP 이미지를 선택하세요.');
    const url = URL.createObjectURL(file);
    try {
      const img = await decode(url),
        scale = Math.min(1, 800 / Math.max(img.width, img.height));
      const c = surface(
        img,
        Math.max(1, Math.round(img.width * scale)),
        Math.max(1, Math.round(img.height * scale)),
      );
      const normalized = c.toDataURL('image/jpeg', 0.9);
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(normalized),
      );
      const id =
        'img_' +
        Array.from(new Uint8Array(hash), (v) =>
          v.toString(16).padStart(2, '0'),
        ).join('');
      try {
        localStorage.setItem(
          prefix + id,
          JSON.stringify({ url: normalized, name: file.name }),
        );
      } catch {
        throw Error(
          '브라우저 저장 공간에 이미지를 저장할 수 없습니다. 더 작은 이미지를 선택하세요.',
        );
      }
      return id;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function grayscale(img, w, h) {
    const data = surface(img, w, h)
      .getContext('2d')
      .getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);
    for (let i = 0; i < gray.length; i++)
      gray[i] =
        data[4 * i] * 0.299 + data[4 * i + 1] * 0.587 + data[4 * i + 2] * 0.114;
    return gray;
  }
  // Normalized cross-correlation over sampled patches, followed by a local pixel search.
  function find(frame, ref, widths) {
    const factor = Math.min(1, 260 / Math.max(frame.width, frame.height));
    const w = Math.max(1, Math.round(frame.width * factor)),
      h = Math.max(1, Math.round(frame.height * factor));
    const pixels = grayscale(frame, w, h),
      n = 12,
      count = n * n,
      patch = grayscale(ref, n, n);
    const mean = patch.reduce((a, b) => a + b, 0) / count;
    for (let i = 0; i < count; i++) patch[i] -= mean;
    const energy = patch.reduce((a, b) => a + b * b, 0);
    if (energy < count * 4)
      return {
        matched: false,
        message: '샘플의 명암 차이가 작아 비교할 수 없습니다.',
      };
    let best = { score: -1 },
      sizes = new Set(widths.map((f) => Math.round(f * w)));
    for (const sw of sizes) {
      const sh = Math.round((sw * ref.height) / ref.width);
      if (sw < 8 || sh < 6 || sw > w || sh > h) continue;
      const offsets = Array.from(
        { length: count },
        (_, i) =>
          Math.min(sh - 1, Math.floor(((Math.floor(i / n) + 0.5) * sh) / n)) *
            w +
          Math.min(sw - 1, Math.floor((((i % n) + 0.5) * sw) / n)),
      );
      const scoreAt = (x, y) => {
        const base = y * w + x;
        let sum = 0,
          sum2 = 0,
          dot = 0;
        for (let i = 0; i < count; i++) {
          const v = pixels[base + offsets[i]];
          sum += v;
          sum2 += v * v;
          dot += v * patch[i];
        }
        const norm = sum2 - (sum * sum) / count;
        return norm < count * 4 ? -1 : dot / Math.sqrt(energy * norm);
      };
      let peak = -1,
        bx = 0,
        by = 0;
      for (let y = 0; y <= h - sh; y += 2)
        for (let x = 0; x <= w - sw; x += 2) {
          const score = scoreAt(x, y);
          if (score > peak) {
            peak = score;
            bx = x;
            by = y;
          }
        }
      for (let y = Math.max(0, by - 2); y <= Math.min(h - sh, by + 2); y++)
        for (let x = Math.max(0, bx - 2); x <= Math.min(w - sw, bx + 2); x++) {
          const score = scoreAt(x, y);
          if (score > best.score)
            best = { score, x: x / w, y: y / h, w: sw / w, h: sh / h };
        }
    }
    return { ...best, matched: best.score >= 0.76 };
  }
  async function evaluate(args) {
    const image = asset(args, 'image'),
      sample = asset(args, 'sample');
    if (!image || !sample)
      return {
        matched: false,
        message: '이 브라우저에 없는 이미지입니다. 파일을 다시 선택하세요.',
      };
    const key = JSON.stringify([
      args.camera,
      args.part,
      args.image,
      args.sample,
    ]);
    if (cache.has(key)) return cache.get(key);
    const task = (async () => {
      const [frame, ref] = await Promise.all([
        decode(image.url),
        decode(sample.url),
      ]);
      const base = VISION_SAMPLES[args.camera].parts[args.part].width;
      const sizes =
        args.image === 'camera_frame' && args.sample === 'part_template'
          ? [base]
          : [
              ref.width / frame.width,
              base,
              0.06,
              0.08,
              0.1,
              0.13,
              0.17,
              0.22,
              0.28,
              0.36,
              0.48,
              0.62,
              0.8,
              1,
            ];
      return find(frame, ref, sizes);
    })().catch(() => ({
      matched: false,
      message: '이미지를 읽을 수 없습니다.',
    }));
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(key, task);
    return task;
  }
  function panel(b, root, onChange, onError) {
    root.className = 'vision-config';
    root.innerHTML =
      '<div class="vision-pair"></div><div class="vision-result" role="status">샘플 매칭 중…</div>';
    const pair = root.firstElementChild;
    let outline = null;
    for (const slot of ['image', 'sample']) {
      const data = asset(b.args, slot),
        isInput = slot === 'image';
      const card = document.createElement('section');
      card.className = 'vision-card';
      card.innerHTML =
        '<h4>' +
        Policy.fields[slot].label +
        '</h4><div class="photo"><div class="image-plane"></div></div><span class="photo-name"></span><div class="photo-actions"><button type="button">이미지 선택</button><input type="file" hidden accept="image/png,image/jpeg,image/webp"></div>';
      const plane = card.querySelector('.image-plane');
      if (data) {
        const img = document.createElement('img');
        img.src = data.url;
        img.alt = (isInput ? '입력 프레임 · ' : '참조 샘플 · ') + data.name;
        plane.append(img);
      }
      if (isInput) {
        outline = document.createElement('span');
        outline.className = 'match-box';
        outline.hidden = true;
        plane.append(outline);
      }
      const name = card.querySelector('.photo-name');
      name.textContent = data?.name ?? '이미지를 다시 선택하세요';
      name.title = name.textContent;
      const input = card.querySelector('input');
      const button = card.querySelector('button');
      button.setAttribute(
        'aria-label',
        Policy.fields[slot].label + ' 파일 선택',
      );
      button.onclick = () => input.click();
      input.onchange = async () => {
        const file = input.files[0];
        if (!file) return;
        button.disabled = true;
        try {
          const id = await store(file);
          if (root.isConnected) onChange(slot, id);
        } catch (err) {
          onError(err.message || '이미지를 읽을 수 없습니다.');
        } finally {
          button.disabled = false;
          input.value = '';
        }
      };
      if (b.args[slot] !== fallbackKeys[slot]) {
        const reset = document.createElement('button');
        reset.textContent = '기본값';
        reset.onclick = () => onChange(slot, fallbackKeys[slot]);
        card.querySelector('.photo-actions').append(reset);
      }
      pair.append(card);
    }
    evaluate({ ...b.args }).then((result) => {
      if (!root.isConnected) return;
      const label = root.querySelector('.vision-result');
      label.classList.toggle('matched', result.matched);
      label.textContent =
        result.message ??
        (result.matched ? '샘플 일치' : '일치 영역 없음') +
          (result.score >= 0 ? ' · 유사도 ' + result.score.toFixed(2) : '');
      if (result.matched) {
        Object.assign(outline.style, {
          left: result.x * 100 + '%',
          top: result.y * 100 + '%',
          width: result.w * 100 + '%',
          height: result.h * 100 + '%',
        });
        outline.hidden = false;
      }
    });
  }
  return { evaluate, panel };
})();
