'use strict';
const CameraViews = (() => {
  // Optical centers in the demo workcell (metres, Z up). These transforms and
  // the 600 × 360 projection were used to capture assets/vision-samples.js.
  const centers = {
    d435_1: [0.92, 0.06, 0.67],
    d435_2: [0.65, -0.52, 0.78],
    d435_3: [0.68, 0.49, 0.86],
    d435_4: [0.34, 0.01, 1.15],
  };
  const aspect = 600 / 360,
    fov = 30;
  function sensorCamera(center) {
    const camera = new THREE.PerspectiveCamera(fov, aspect, 0.015, 8);
    camera.up.set(0, 0, 1);
    camera.position.set(...center);
    camera.lookAt(0.147, 0, 0.12);
    camera.updateMatrixWorld();
    return camera;
  }
  function rigModel(camera) {
    const group = new THREE.Group();
    group.position.copy(camera.position);
    group.quaternion.copy(camera.quaternion);
    const shell = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.041, 0.035),
      new THREE.MeshStandardMaterial({
        color: 0xa8b7bb,
        metalness: 0.35,
        roughness: 0.55,
      }),
    );
    shell.position.z = 0.019;
    group.add(shell);
    const face = new THREE.Mesh(
      new THREE.BoxGeometry(0.112, 0.032, 0.004),
      new THREE.MeshStandardMaterial({ color: 0x172c36 }),
    );
    group.add(face);
    for (const x of [-0.039, 0, 0.039]) {
      const lens = new THREE.Mesh(
        new THREE.CircleGeometry(0.008, 12),
        new THREE.MeshBasicMaterial({ color: 0x79bea9 }),
      );
      lens.position.set(x, 0, -0.003);
      lens.rotation.y = Math.PI;
      group.add(lens);
    }
    // Small section of the actual perspective frustum in camera space (-Z forward).
    const depth = 0.2,
      y = depth * Math.tan(THREE.MathUtils.degToRad(fov / 2)),
      x = y * aspect;
    const corners = [
      [-x, -y, -depth],
      [x, -y, -depth],
      [x, y, -depth],
      [-x, y, -depth],
    ];
    const vertices = corners.flatMap((c, i) => [
      0,
      0,
      0,
      ...c,
      ...c,
      ...corners[(i + 1) % 4],
    ]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(vertices, 3),
    );
    group.add(
      new THREE.LineSegments(
        geometry,
        new THREE.LineBasicMaterial({
          color: 0x80d9bb,
          transparent: true,
          opacity: 0.84,
        }),
      ),
    );
    return group;
  }
  function attach(el, live) {
    const select = document.getElementById('camera-view');
    const label = el.querySelector('.view-label-text');
    const labels = Policy.fields.camera.choices;
    const sensors = Object.keys(labels);
    let view = 'overview';
    const rigs = new THREE.Group(),
      cameras = {},
      tags = {};
    const grid = document.createElement('div');
    grid.className = 'camera-grid';
    el.append(grid);
    function viewButton(id, cls) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = cls;
      button.textContent = labels[id];
      button.setAttribute('aria-label', labels[id] + ' 시점 보기');
      button.onclick = () => {
        show(id);
        select.focus({ preventScroll: true });
      };
      return button;
    }
    for (const id of sensors) {
      select.add(new Option(labels[id], id));
      const tile = document.createElement('div');
      tile.className = 'camera-tile';
      if (!live) {
        const img = document.createElement('img');
        img.src = VISION_SAMPLES[id].frame;
        img.alt = labels[id] + ' 정지 샘플';
        tile.append(img);
      }
      const openTile = viewButton(id, 'camera-tile-button');
      const caption = document.createElement('span');
      caption.className = 'camera-tile-label';
      caption.textContent = labels[id];
      openTile.replaceChildren(caption);
      tile.append(openTile);
      grid.append(tile);
      if (live) {
        cameras[id] = sensorCamera(centers[id]);
        rigs.add(rigModel(cameras[id]));
        tags[id] = viewButton(id, 'camera-tag');
        el.append(tags[id]);
      }
    }
    select.add(new Option('카메라 4분할', 'grid'));
    let still;
    if (live) live.scene.add(rigs);
    else {
      still = document.createElement('img');
      still.className = 'camera-still';
      el.prepend(still);
    }
    function show(id) {
      view = id;
      select.value = view;
      el.dataset.view = view;
      const overview = view === 'overview',
        single = Object.hasOwn(labels, view);
      label.textContent = overview ? 'M80 WORKCELL' : (labels[view] ?? '');
      el.querySelector('.view-label').hidden = view === 'grid';
      el.querySelector('.view-axis').hidden = !overview;
      grid.hidden = view !== 'grid';
      rigs.visible = overview;
      if (live) {
        if (!overview) for (const tag of Object.values(tags)) tag.hidden = true;
        live.redraw();
      } else {
        el.querySelector('.fallback').hidden = !overview;
        still.hidden = !single;
        if (single) {
          still.src = VISION_SAMPLES[id].frame;
          still.alt = labels[id] + ' 정지 샘플';
        }
      }
    }
    select.onchange = () => show(select.value);
    // Keep the original sensor aspect ratio, including in each mosaic tile.
    function renderFeed(id, x, y, w, h) {
      const width = Math.min(w, Math.round(h * aspect)),
        height = Math.min(h, Math.round(w / aspect));
      if (width < 1 || height < 1) return;
      const rect = [
        x + Math.floor((w - width) / 2),
        y + Math.floor((h - height) / 2),
        width,
        height,
      ];
      live.renderer.setViewport(...rect);
      live.renderer.setScissor(...rect);
      live.renderer.render(live.scene, cameras[id]);
    }
    const point = new THREE.Vector3(),
      size = new THREE.Vector2();
    function draw() {
      const { renderer, scene, overviewCamera } = live;
      const { x: w, y: h } = renderer.getSize(size);
      if (view === 'overview') {
        renderer.render(scene, overviewCamera);
        for (const id of sensors) {
          point.copy(cameras[id].position).project(overviewCamera);
          const u = ((point.x + 1) * w) / 2,
            v = ((1 - point.y) * h) / 2;
          const tag = tags[id];
          tag.hidden =
            point.z < -1 || point.z > 1 || u < 0 || u > w || v < 0 || v > h;
          tag.style.left = Math.min(w - 27, Math.max(27, u)) + 'px';
          tag.style.top = Math.max(19, v - 4) + 'px';
        }
        return;
      }
      renderer.setClearColor(0x101b20);
      renderer.clear();
      renderer.setScissorTest(true);
      if (view === 'grid') {
        const col = Math.floor(w / 2),
          row = Math.floor(h / 2);
        sensors.forEach((id, i) => {
          const right = i % 2 === 1,
            top = i < 2;
          renderFeed(
            id,
            right ? col + 1 : 0,
            top ? row + 1 : 0,
            right ? w - col - 1 : col,
            top ? h - row - 1 : row,
          );
        });
      } else renderFeed(view, 0, 0, w, h);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, w, h);
    }
    // init() will draw once the observer has sized the canvas.
    el.dataset.view = view;
    grid.hidden = true;
    if (still) still.hidden = true;
    return { draw, show };
  }
  return { attach };
})();
