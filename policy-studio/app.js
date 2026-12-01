'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const { types, fields, groups } = Policy;
  document
    .querySelectorAll('[data-icon]')
    .forEach((el) => el.insertAdjacentHTML('afterbegin', ico(el.dataset.icon)));
  const exampleName = new URLSearchParams(location.search).get('example');
  const key =
    'lorvan-m80-policy-studio-1' +
    (['parallel', 'ports', 'control', 'error'].includes(exampleName)
      ? '-' + exampleName
      : '');
  let { blocks, variables } = Policy.example(exampleName),
    stored = null,
    saveWorking = true;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved) {
      const edit = Policy.parseDocument(saved.edit);
      stored = Policy.parseDocument(saved.compiled);
      blocks = edit.blocks;
      variables = edit.variables;
    }
  } catch {}
  let selected =
      (exampleName === 'error' ? blocks[0] : blocks[1])?.id ?? blocks[0]?.id,
    editCode = Policy.code(blocks, variables);
  let compiled = stored
    ? Policy.code(stored.blocks, stored.variables)
    : editCode;
  let compiledBlocks = compiled === editCode ? blocks : stored.blocks;
  let plan = Workcell.plan(
      compiledBlocks,
      compiled === editCode ? variables : stored.variables,
    ),
    preview = compiled === editCode ? plan : null,
    pos = 0,
    playing = false,
    lastStamp = 0,
    frameID = null,
    view = 'graph',
    drag = null,
    toastTimer;
  const webgl = Workcell.init($('viewport'));
  const dirty = () => editCode !== compiled;
  const draftPlan = () => (preview ??= Workcell.plan(blocks, variables));
  const invalidate = () => {
    editCode = Policy.code(blocks, variables);
    preview = null;
  };
  const entries = () => Policy.entries(blocks);
  const lookup = (id) => entries().find((e) => e.block.id === id);
  function choose(id, showSettings = true) {
    selected = id;
    graph();
    settings();
    if (showSettings && matchMedia('(max-width:900px)').matches)
      showPane('inspector');
  }
  function msg(t) {
    $('toast').textContent = t;
    $('toast').classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 2200);
  }
  function save() {
    try {
      localStorage.setItem(key, JSON.stringify({ edit: editCode, compiled }));
    } catch {
      saveWorking = false;
    }
    if (!saveWorking)
      $('save-state').lastChild.textContent = '이 세션에만 저장';
  }
  function showPane(name) {
    $('desk').dataset.pane = name;
    document.querySelectorAll('[data-pane]').forEach((el) => {
      if (el.tagName === 'BUTTON')
        el.classList.toggle('active', el.dataset.pane === name);
    });
  }
  document
    .querySelectorAll('.mobile-nav button')
    .forEach((el) => (el.onclick = () => showPane(el.dataset.pane)));
  function entry(kind, addIcon = true) {
    const type = types[kind];
    return (
      '<button type="button" draggable="true" class="lib-btn ' +
      type.group +
      '" data-kind="' +
      kind +
      '" title="' +
      type.name +
      ' 추가"><span class="tiny">' +
      ico(type.icon, 16) +
      '</span>' +
      type.name +
      (addIcon ? '<span class="plus">' + ico('plus', 13) + '</span>' : '') +
      '</button>'
    );
  }
  function catalog() {
    const query = $('search').value.trim().toLowerCase();
    let html = '';
    for (const [cat, name] of Object.entries(groups)) {
      const list = Object.keys(types).filter(
        (k) =>
          types[k].group === cat &&
          (name + types[k].name + k).toLowerCase().includes(query),
      );
      if (list.length)
        html +=
          '<div class="lib-group ' +
          cat +
          '"><div class="lib-heading"><i></i>' +
          name +
          '</div>' +
          list.map((k) => entry(k)).join('') +
          '</div>';
    }
    $('catalog').innerHTML =
      html || '<p class="empty">검색 결과가 없습니다.</p>';
  }
  $('search').oninput = catalog;
  const expandedBlocks = new WeakSet();
  function blockIssue(previewPlan, id) {
    return (
      previewPlan.issues.find((i) => i.id === id) ??
      previewPlan.recoveries.findLast((e) => e.id === id)
    );
  }
  function graph() {
    drawVariables();
    const ul = $('flow');
    ul.replaceChildren();
    $('split').disabled =
      blocks.length < 2 ||
      !blocks.some((b, i) => i > 0 && !b.branches && !blocks[i - 1].branches);
    $('graph').classList.toggle(
      'has-fork',
      entries().some((e) => e.block.branches || e.block.sections),
    );
    const focusBlock = lookup(selected)?.block;
    configureDelete($('delete-selected'), focusBlock);
    const upstream = new Set(
      Control.refs(focusBlock ?? {})
        .filter((r) => r.kind === 'out')
        .map((r) => r.name),
    );
    const previewPlan = draftPlan();
    const lastSpan = new Map(previewPlan.spans.map((sp) => [sp.id, sp]));
    function card(b) {
      const typ = types[b.kind];
      const shell = document.createElement('div');
      shell.className = 'block io-block';
      const row = document.createElement('div');
      row.className = 'io-header';
      const select = document.createElement('button');
      select.type = 'button';
      select.draggable = true;
      select.className = 'io-heading';
      select.setAttribute('aria-pressed', String(b.id === selected));
      select.innerHTML =
        '<span class="type-icon">' +
        ico(typ.icon) +
        '</span><strong>' +
        typ.name +
        '</strong>';
      const summary = document.createElement('small');
      summary.className = 'io-brief';
      summary.textContent = Policy.brief(b);
      select.append(summary);
      select.onclick = () => choose(b.id);

      const sockets = BlockUI.sockets(
        b,
        lastSpan.get(b.id),
        previewPlan.decisions[b.id],
        formatValue,
        blockIssue(previewPlan, b.id),
      );
      sockets.id = 'ports-' + b.id;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'io-toggle';
      toggle.innerHTML = ico('down', 16);
      toggle.setAttribute('aria-controls', sockets.id);
      function display(open) {
        sockets.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.title = typ.name + ' 입력·출력 ' + (open ? '접기' : '펼치기');
        toggle.setAttribute('aria-label', toggle.title);
      }
      toggle.onclick = () => {
        const open = sockets.hidden;
        if (open) expandedBlocks.add(b);
        else expandedBlocks.delete(b);
        display(open);
      };
      display(expandedBlocks.has(b));
      row.append(select, toggle);
      shell.append(row, sockets);
      return shell;
    }
    function renderBlock(b, i, list, lane = null) {
      if (b.branches) {
        const group = document.createElement('li');
        group.dataset.id = b.id;
        group.className =
          'fork-group control' + (selected === b.id ? ' selected' : '');
        group.innerHTML =
          '<div class="fork-lanes"></div><div class="join-label">' +
          ico('check', 13) +
          '두 분기 완료 후 합류</div>';
        group.prepend(card(b));
        const holder = group.querySelector('.fork-lanes');
        for (const side of Policy.lanes) {
          const branch = b.branches[side],
            col = document.createElement('div');
          col.className = 'fork-lane';
          col.dataset.group = b.id;
          col.dataset.lane = side;
          col.dataset.section = side;
          const parts = [
            ...new Set(
              branch
                .filter((n) => n.kind === 'locate')
                .map((n) => Policy.label('part', n.args.part)),
            ),
          ];
          col.innerHTML =
            '<div class="lane-head"><b>' +
            Policy.label('arm', side) +
            '</b><small>' +
            parts.join(' · ') +
            '</small></div><ol></ol><button class="lane-add">' +
            ico('plus', 13) +
            '블록 추가</button>';
          branch.forEach((node, j) =>
            renderBlock(node, j, col.querySelector('ol'), side),
          );
          const addBtn = col.querySelector(':scope > .lane-add');
          addBtn.setAttribute(
            'aria-label',
            Policy.label('arm', side) + ' 분기에 블록 추가',
          );
          addBtn.onclick = () => picker(branch, side);
          holder.append(col);
        }
        list.append(group);
        return;
      }
      const typ = types[b.kind],
        li = document.createElement('li');
      li.dataset.id = b.id;
      li.className =
        'step ' + typ.group + (b.id === selected ? ' selected' : '');
      const order = document.createElement('span');
      order.className = 'order';
      order.textContent = String(i + 1).padStart(2, '0');
      li.append(order, card(b));
      if (b.out && upstream.has(b.out)) li.classList.add('feeds-selected');
      if (
        focusBlock?.out &&
        Control.refs(b).some(
          (r) => r.kind === 'out' && r.name === focusBlock.out,
        )
      )
        li.classList.add('uses-selected');
      if (b.sections) {
        const group = document.createElement('li');
        group.className = 'control-group';
        group.dataset.id = b.id;
        const head = document.createElement('div');
        head.className = li.className;
        head.append(...li.childNodes);
        group.append(head);
        for (const [key, nodes] of Object.entries(b.sections)) {
          const col = document.createElement('div');
          col.className = 'flow-section';
          col.dataset.group = b.id;
          col.dataset.section = key;
          col.dataset.lane = lane ?? '';
          const label = document.createElement('div');
          label.className = 'section-label';
          label.textContent = BlockUI.sectionName[key];
          const body = document.createElement('ol');
          nodes.forEach((node, i) => renderBlock(node, i, body, lane));
          const add = document.createElement('button');
          add.className = 'lane-add';
          add.textContent =
            key === 'handlers' ? '+ 처리 블록 추가' : '+ 블록 추가';
          add.setAttribute('aria-label', label.textContent + '에 블록 추가');
          add.onclick = () => picker(nodes, lane);
          col.append(label, body, add);
          group.append(col);
        }
        list.append(group);
        return;
      }
      list.append(li);
    }
    blocks.forEach((b, i) => renderBlock(b, i, ul));
  }
  function relink() {
    if (!dirty()) {
      compiledBlocks = blocks;
      plan = draftPlan();
      verifyInputs(blocks, plan);
    }
  }
  function afterEdit() {
    invalidate();
    pause();
    pos = 0;
    relink();
    drawPlayer();
    graph();
    settings();
    status();
    save();
  }
  function handlerSlot(list) {
    return entries().some((e) => e.block.sections?.handlers === list);
  }
  function handlerIndex(list, index, kind) {
    if (kind === 'except') return list.length;
    const fallback = list.findIndex((b) => b.kind === 'except');
    return fallback < 0 ? index : Math.min(index, fallback);
  }
  function add(kind, destination = null, at = null, side = null) {
    const current = lookup(selected);
    let list = destination ?? current?.list ?? blocks;
    let index = at ?? (current ? current.index + 1 : list.length);
    const lane = destination ? side : current?.lane;
    const handler = Control.isHandler(kind);
    let guard = null;
    if (handler && !destination) {
      for (
        let entry = current;
        entry;
        entry = entry.parent && lookup(entry.parent.id)
      ) {
        if (entry.block.kind === 'try') {
          guard = entry.block;
          break;
        }
      }
      if (guard) {
        list = guard.sections.handlers;
        index = list.length;
      }
    }
    if (
      !handler &&
      !destination &&
      (current?.block.kind === 'try' || Control.isHandler(current?.block.kind))
    ) {
      list = current.block.sections.attempt ?? current.block.sections.recover;
      index = list.length;
    }
    const slot = handlerSlot(list);
    if (slot && !handler) {
      msg('오류 처리 영역에는 catch 또는 except를 추가하세요.');
      return;
    }
    if (kind === 'except' && slot && list.some((b) => b.kind === 'except')) {
      msg('이 try에는 이미 기본 except가 있습니다.');
      return;
    }
    if (kind === 'parallel' && lane) {
      msg('병렬 분기는 주 실행 순서에 추가하세요.');
      return;
    }
    const wrap = handler && !slot;
    if (entries().length + (wrap ? 2 : 1) > 80) {
      msg('최대 80개 블록까지 추가할 수 있습니다.');
      return;
    }
    const args =
      lane && Object.hasOwn(types[kind].defaults, 'arm') ? { arm: lane } : {};
    if (kind === 'locate' && lane)
      args.part = lane === 'left' ? 'large_ring' : 'small_ring';
    const b = Policy.block(kind, args);
    if (wrap) {
      guard = Policy.block('try');
      guard.sections.handlers.push(b);
      list.splice(index, 0, guard);
    } else list.splice(handler ? handlerIndex(list, index, kind) : index, 0, b);
    selected = b.id;
    afterEdit();
    showPane('workspace');
    setView('graph');
    requestAnimationFrame(() =>
      $('flow')
        .querySelector('[data-id="' + b.id + '"]')
        ?.scrollIntoView({ block: 'nearest' }),
    );
  }
  $('catalog').onclick = (e) => {
    const button = e.target.closest('[data-kind]');
    if (button) add(button.dataset.kind);
  };
  $('catalog').ondragstart = (e) => {
    const item = e.target.closest('[data-kind]');
    if (item) {
      drag = { kind: item.dataset.kind };
      e.dataTransfer.setData('text/plain', item.dataset.kind);
      e.dataTransfer.effectAllowed = 'copy';
    }
  };
  $('flow').ondragstart = (e) => {
    const li = e.target.closest('[data-id]');
    if (li) {
      drag = { id: li.dataset.id };
      e.dataTransfer.setData('text/plain', li.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
    }
  };
  document.addEventListener('dragend', () => {
    drag = null;
    $('canvas').classList.remove('dragging');
  });
  $('canvas').ondragover = (e) => {
    if (drag) {
      e.preventDefault();
      $('canvas').classList.add('dragging');
    }
  };
  $('canvas').ondragleave = (e) => {
    if (!$('canvas').contains(e.relatedTarget))
      $('canvas').classList.remove('dragging');
  };
  $('canvas').ondrop = (e) => {
    if (!drag) return;
    e.preventDefault();
    $('canvas').classList.remove('dragging');
    const col = e.target.closest('[data-section]'),
      side = col?.dataset.lane || null;
    const parent = col && lookup(col.dataset.group).block;
    const list = col
      ? (parent.branches ?? parent.sections)[col.dataset.section]
      : blocks;
    const item = e.target.closest('[data-id]'),
      hit = item ? lookup(item.dataset.id) : null;
    let dest =
      hit?.list === list
        ? hit.index +
          Number(
            e.clientY >
              item.getBoundingClientRect().top + item.offsetHeight / 2,
          )
        : list.length;
    if (drag.kind) add(drag.kind, list, dest, side);
    else {
      const src = lookup(drag.id);
      if (
        src &&
        col &&
        Policy.entries([src.block]).some(
          (e) => e.block.id === col.dataset.group,
        )
      ) {
        drag = null;
        return;
      }
      if (
        src &&
        (Control.isHandler(src.block.kind) !== handlerSlot(list) ||
          (src.block.kind === 'except' &&
            list.some((b) => b.kind === 'except' && b !== src.block)))
      ) {
        msg(
          'catch와 except는 try의 오류 처리 영역에 배치하세요. 기본 except는 하나만 사용할 수 있습니다.',
        );
        drag = null;
        return;
      }
      if (
        src &&
        side &&
        Policy.entries([src.block]).some((e) => e.block.branches)
      ) {
        msg('병렬 분기는 주 실행 순서에서 이동할 수 있습니다.');
      } else if (src) {
        if (src.list === list && src.index < dest) dest--;
        src.list.splice(src.index, 1);
        list.splice(
          Control.isHandler(src.block.kind)
            ? handlerIndex(list, dest, src.block.kind)
            : dest,
          0,
          src.block,
        );
        if (side)
          for (const { block } of Policy.entries([src.block]))
            if (block.args.arm) block.args.arm = side;
        selected = src.block.id;
        afterEdit();
      }
    }
    drag = null;
  };
  function editBtn(action, text, disabled = false) {
    return (
      '<button class="iconbtn" type="button" data-edit="' +
      action +
      '" title="' +
      text +
      '" aria-label="' +
      text +
      '" ' +
      (disabled ? 'disabled' : '') +
      '>' +
      ico(action, 15) +
      '</button>'
    );
  }
  function configureDelete(button, block) {
    const label =
      block?.branches || block?.sections ? '하위 포함 삭제' : '블록 삭제';
    button.innerHTML = ico('trash', 14) + label;
    button.title = block
      ? types[block.kind].name + ' · ' + label
      : '삭제할 블록을 선택하세요';
    button.disabled = !block;
    button.onclick = deleteSelected;
  }
  function deleteSelected() {
    const entry = lookup(selected);
    if (!entry) return;
    const { list, index, block, parent } = entry;
    list.splice(index, 1);
    selected = list[index]?.id ?? list[index - 1]?.id ?? parent?.id;
    afterEdit();
    msg(
      types[block.kind].name +
        (block.branches || block.sections
          ? '와 하위 블록을 삭제했습니다.'
          : ' 블록을 삭제했습니다.'),
    );
  }
  function settings() {
    const body = $('settings-body'),
      entry = lookup(selected),
      b = entry?.block,
      idx = entry?.index,
      list = entry?.list;
    $('active-index').textContent = b
      ? (entry.lane ? Policy.label('arm', entry.lane) + ' · ' : 'BLOCK ') +
        String(idx + 1).padStart(2, '0')
      : '';
    if (!b) {
      body.innerHTML = '<p class="empty">설정할 블록을 선택하세요.</p>';
      return;
    }
    const type = types[b.kind];
    body.innerHTML =
      '<div class="selected-head ' +
      type.group +
      '"><div class="type-icon">' +
      ico(type.icon) +
      '</div><div><strong>' +
      type.name +
      '</strong><span class="api">' +
      (b.branches
        ? 'ThreadPoolExecutor'
        : b.kind === 'try'
          ? 'try'
          : b.kind === 'except'
            ? 'except Exception'
            : b.kind === 'catch'
              ? 'except ' + b.args.error_type
              : b.kind === 'condition'
                ? 'if / else'
                : b.kind === 'repeat'
                  ? b.mode === 'until'
                    ? 'while'
                    : 'for'
                  : b.calc
                    ? 'expression'
                    : 'robot.' + b.kind + '()') +
      '</span></div><div class="edit-tools">' +
      editBtn('up', '위로 이동', idx === 0 || b.kind === 'except') +
      editBtn(
        'down',
        '아래로 이동',
        idx === list.length - 1 ||
          (b.kind === 'catch' && list[idx + 1]?.kind === 'except'),
      ) +
      '<button type="button" class="delete-block" data-edit="trash"></button>' +
      '</div></div><div class="fields"></div>';
    const grid = body.querySelector('.fields');
    const isMove = b.kind === 'move_to';
    const span = draftPlan().spans.findLast((sp) => sp.id === b.id);
    const pose = isMove
      ? (span?.requestedPose ??
        (b.args.target === 'pose'
          ? Object.fromEntries(Policy.axes.map((k) => [k, b.args[k]]))
          : null))
      : null;
    const directPose = () =>
      Object.fromEntries(
        Policy.axes.map((k) => [k, pose?.[k] ?? Ports.defaults('pose6d')[k]]),
      );
    const badInput = blockIssue(draftPlan(), b.id);
    if (badInput) {
      const error = document.createElement('p');
      error.className = 'port-error';
      error.textContent = badInput.label;
      grid.before(error);
    }
    function bind(slot, ref) {
      if (ref) {
        b.bindings ??= {};
        b.bindings[slot] = ref;
      } else if (b.bindings) {
        if (slot !== 'pose' && Policy.check(slot, span?.resolved[slot]))
          b.args[slot] = span.resolved[slot];
        delete b.bindings[slot];
      }
      if (slot === 'pose') {
        for (const axis of Policy.axes) delete b.args[axis];
        if (ref) {
          b.args.target = 'input';
          b.args.offset_z ??= 0;
          delete b.args.height;
          delete b.bindings.height;
        } else {
          b.args.target = 'pose';
          Object.assign(b.args, directPose());
          delete b.args.offset_z;
          if (b.bindings) delete b.bindings.offset_z;
        }
      }
      afterEdit();
    }
    function sourceSelect(slot) {
      const select = document.createElement('select');
      select.name = 'source-' + slot;
      select.className = 'port-picker';
      const name = slot === 'pose' ? '목표 자세' : fields[slot].label;
      select.setAttribute('aria-label', name + ' 입력 소스');
      const existing = b.bindings?.[slot],
        refs = [null];
      let found = !existing;
      select.add(
        new Option(
          slot === 'pose' ? '프리셋 또는 직접 입력' : '직접 입력',
          '0',
        ),
      );
      function choice(text, ref, producer = null) {
        const i = refs.push({ ref, producer }) - 1,
          option = new Option(text, String(i));
        select.add(option);
        if (
          existing &&
          ref.kind === existing.kind &&
          ref.name === existing.name &&
          ref.port === existing.port
        ) {
          select.value = String(i);
          found = true;
        }
      }
      for (const v of variables.filter(
        (v) => v.type === Ports.inputTypes[slot],
      ))
        choice('변수 · ' + v.name, { kind: 'var', name: v.name });
      for (const src of Ports.eligible(blocks, b.id)) {
        for (const port of Ports.outputsFor(src)) {
          if (Ports.ports[port].type !== Ports.inputTypes[slot]) continue;
          choice(
            (src.out ??
              types[src.kind].name +
                ' #' +
                (entries().findIndex((e) => e.block === src) + 1)) +
              ' → ' +
              Ports.ports[port].name,
            { kind: 'out', name: src.out, port },
            src,
          );
        }
      }
      if (!found) {
        select.add(
          new Option('연결 확인 · ' + Ports.refLabel(existing), 'invalid'),
        );
        select.value = 'invalid';
      }
      select.onchange = () => {
        const item = refs[Number(select.value)];
        if (item?.producer)
          item.ref.name = Ports.ensureOutput(blocks, item.producer);
        bind(slot, item?.ref ?? null);
      };
      return select;
    }
    function changed(k, val) {
      const wasNamed = isMove && b.args.target !== 'pose';
      if (isMove && k === 'target' && val === 'input') {
        b.args.target = 'input';
        delete b.args.height;
        for (const axis of Policy.axes) delete b.args[axis];
        b.args.offset_z ??= 0;
        if (b.bindings) delete b.bindings.height;
        afterEdit();
        return;
      }
      if (isMove && (k === 'target' || Policy.axes.includes(k))) {
        if (b.bindings) {
          delete b.bindings.pose;
          delete b.bindings.offset_z;
        }
        delete b.args.offset_z;
      }
      if (
        isMove &&
        (Policy.axes.includes(k) || (k === 'target' && val === 'pose'))
      ) {
        if (wasNamed) Object.assign(b.args, directPose());
        b.args.target = 'pose';
        delete b.args.height;
        if (b.bindings) delete b.bindings.height;
      } else if (isMove && k === 'target') {
        for (const axis of Policy.axes) delete b.args[axis];
        b.args.height ??= 35;
      }
      b.args[k] = val;
      afterEdit();
    }
    function field(container, k, v) {
      const f = fields[k],
        label = document.createElement('label');
      label.className = 'field';
      const title = document.createElement('span');
      title.textContent = f.label;
      const wrap = document.createElement('span');
      wrap.className = 'input-wrap';
      let input;
      if (f.choices) {
        input = document.createElement('select');
        for (const [value, name] of Object.entries(f.choices))
          input.add(new Option(name, value));
        wrap.append(input);
      } else {
        input = document.createElement('input');
        input.type = 'number';
        input.min = f.min;
        input.max = f.max;
        input.step = f.step;
        input.required = true;
        const unit = document.createElement('em');
        unit.textContent = f.unit;
        wrap.append(input, unit);
      }
      if (entry.lane && k === 'arm') {
        input.disabled = true;
        input.title = '사용할 팔은 병렬 분기에서 결정됩니다.';
      }
      input.name = k;
      input.value = v;
      label.append(title, wrap);
      if (b.bindings?.[k]) {
        input.disabled = true;
        input.value = span?.resolved[k] ?? v;
      }
      container.append(label);
      if (Ports.inputTypes[k]) {
        const source = sourceSelect(k);
        const cell = document.createElement('div');
        cell.className = 'input-port-field';
        label.replaceWith(cell);
        cell.append(label, source);
      }
      input.onchange = () => {
        const val = f.choices ? input.value : input.valueAsNumber;
        if (!Policy.check(k, val)) {
          input.setCustomValidity(
            '허용 범위 ' + f.min + ' ~ ' + f.max + ' ' + (f.unit || ''),
          );
          input.reportValidity();
          return;
        }
        input.setCustomValidity('');
        changed(k, val);
      };
      input.oninput = () => input.setCustomValidity('');
      input.onblur = () => {
        if (!input.checkValidity()) {
          input.value = b.args[k] ?? pose?.[k] ?? v;
          input.setCustomValidity('');
        }
      };
    }
    for (const [k, v] of Object.entries(b.args)) {
      if (!Policy.axes.includes(k) && !fields[k].builtin) field(grid, k, v);
    }
    if (isMove) {
      const cable = document.createElement('label');
      cable.className = 'pose-source field';
      cable.append(
        document.createTextNode('목표 자세 입력 · 6D'),
        sourceSelect('pose'),
      );
      grid.before(cable);
    }
    if (isMove && pose) {
      const section = document.createElement('section');
      section.className = 'pose-config';
      section.innerHTML =
        '<div class="config-head"><h3>TCP 목표 자세</h3><span>' +
        Policy.label('arm', b.args.arm) +
        ' FR3 베이스</span></div><div class="pose-fields"></div><p class="config-note">고정축 RPY · Rz × Ry × Rx' +
        (b.args.target === 'input'
          ? ' · 연결값에 Z 오프셋 적용'
          : b.args.target === 'pose'
            ? ''
            : ' · 값을 바꾸면 직접 입력으로 전환됩니다.') +
        '</p>';
      for (const k of Policy.axes)
        field(section.querySelector('.pose-fields'), k, pose[k]);
      if (b.args.target === 'input')
        section.querySelectorAll('input').forEach((el) => (el.readOnly = true));
      body.append(section);
    }
    if (b.kind === 'insert') {
      const note = document.createElement('p');
      note.className = 'config-note';
      note.textContent =
        '최대 힘은 삽입 명령의 접촉력 상한입니다. 미리보기에는 기구학 궤적을 표시합니다.';
      body.append(note);
    }
    if (b.kind === 'grasp') {
      const note = document.createElement('p');
      note.className = 'config-note';
      note.textContent =
        '폭은 두 손가락 사이의 목표 간격입니다. 힘은 제어 명령값으로 기록됩니다.';
      body.append(note);
    }
    if (b.kind === 'locate') {
      const section = document.createElement('div');
      body.append(section);
      Vision.panel(b, section, changed, msg);
    }
    if (b.branches) {
      const stats = document.createElement('div');
      stats.className = 'fork-info';
      const duration = plan.stages.find(
        (st) => st.id === b.id && st.kind === 'parallel',
      );
      for (const arm of Policy.lanes) {
        const count = b.branches[arm].length;
        const elapsed =
          !dirty() && duration
            ? (duration.tracks[arm].end - duration.start).toFixed(1) + '초 · '
            : '';
        stats.insertAdjacentHTML(
          'beforeend',
          '<div><b>' +
            Policy.label('arm', arm) +
            '</b><span>' +
            elapsed +
            count +
            '개 블록</span></div>',
        );
      }
      const ungroup = document.createElement('button');
      ungroup.className = 'btn';
      ungroup.textContent = '순차로 풀기';
      ungroup.onclick = () => {
        const nodes = Policy.lanes.flatMap((l) => b.branches[l]);
        list.splice(idx, 1, ...nodes);
        selected = nodes[0]?.id ?? list[idx]?.id ?? list[idx - 1]?.id;
        afterEdit();
      };
      const note = document.createElement('p');
      note.className = 'config-note';
      note.textContent =
        '두 팔이 동시에 시작합니다. 순차로 풀면 오른팔 작업 다음에 왼팔 작업을 배치합니다.';
      body.append(stats, note, ungroup);
    }
    if (b.kind === 'try' || Control.isHandler(b.kind)) {
      const note = document.createElement('p');
      note.className = 'config-note';
      note.textContent = {
        try: '오류가 발생하면 남은 작업을 건너뛰고 일치하는 처리 블록으로 이동합니다.',
        catch: '지정한 오류가 발생하면 복구 작업을 실행합니다.',
        except:
          '앞선 catch에 해당하지 않는 오류가 발생하면 복구 작업을 실행합니다.',
      }[b.kind];
      body.append(note);
    }
    if (b.test || b.calc)
      BlockUI.controls(grid, b, blocks, variables, afterEdit);
    if (Ports.outputsFor(b).length) {
      const panel = document.createElement('section');
      panel.className = 'output-panel';
      const head = document.createElement('h3');
      head.textContent = '출력 포트';
      panel.append(head);
      for (const port of Ports.outputsFor(b)) {
        const meta = Ports.ports[port],
          row = document.createElement('div'),
          name = document.createElement('strong'),
          type = document.createElement('small'),
          value = document.createElement('span');
        name.textContent = BlockUI.outName(b, port);
        type.textContent = Ports.types[meta.type].label;
        value.textContent = badInput
          ? badInput.runtime
            ? '오류 · ' + badInput.type
            : '입력 연결 확인'
          : !span
            ? '미실행'
            : formatValue(meta.type, span?.output[port]);
        row.append(name, type, value);
        panel.append(row);
      }
      if (b.kind === 'locate') {
        const note = document.createElement('p');
        note.className = 'config-note';
        note.textContent =
          '6D 출력은 매칭할 부품의 시뮬레이션 장면 자세입니다.';
        panel.append(note);
      }
      body.append(panel);
    }
    configureDelete(body.querySelector('[data-edit="trash"]'), b);
    body.querySelectorAll('[data-edit="up"], [data-edit="down"]').forEach(
      (btn) =>
        (btn.onclick = () => {
          const act = btn.dataset.edit;
          const next = idx + (act === 'up' ? -1 : 1);
          [list[idx], list[next]] = [list[next], list[idx]];
          afterEdit();
        }),
    );
  }
  function status() {
    const changed = dirty();
    $('count').textContent = entries().length + ' blocks';
    $('compile-status').textContent = changed
      ? '변경됨 · 컴파일 필요'
      : plan.issues.length
        ? '코드 생성 · 미리보기 확인 필요'
        : '컴파일 완료';
    $('compile-status').previousElementSibling.classList.toggle(
      'dirty',
      changed,
    );
    $('code-output').textContent = compiled;
    $('code-state').textContent = changed
      ? '마지막 컴파일 결과입니다. 변경 사항은 컴파일하면 반영됩니다.'
      : '블록을 컴파일한 Python 코드입니다.';
  }
  function setView(v) {
    view = v;
    const graph = v === 'graph';
    $('canvas').hidden = !graph;
    $('delete-selected').hidden = !graph;
    $('code-view').hidden = graph;
    for (const [id, flag] of [
      ['graph-tab', graph],
      ['code-tab', !graph],
    ]) {
      $(id).classList.toggle('active', flag);
      $(id).setAttribute('aria-pressed', String(flag));
    }
  }
  $('graph-tab').onclick = () => setView('graph');
  $('code-tab').onclick = () => setView('code');
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(compiled);
      msg('Python 코드를 복사했습니다.');
    } catch {
      const sel = window.getSelection(),
        range = document.createRange();
      range.selectNodeContents($('code-output'));
      sel.removeAllRanges();
      sel.addRange(range);
      msg('코드를 선택했습니다. 복사 단축키를 누르세요.');
    }
  };
  function modal(title, html) {
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = html;
    if (!$('modal').open) $('modal').showModal();
  }
  $('modal').addEventListener('click', (e) => {
    if (e.target === $('modal')) {
      const r = e.target.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        e.target.close();
    }
  });
  function formatValue(type, value) {
    if (value == null) return '—';
    if (type === 'joints')
      return value.map((q) => +q.toFixed(1)).join(' · ') + '°';
    if (type === 'pose6d')
      return (
        Ports.frames[value.frame] +
        ' · (' +
        Policy.axes
          .slice(0, 3)
          .map((k) => +value[k].toFixed(1))
          .join(', ') +
        ') mm · (' +
        Policy.axes
          .slice(3)
          .map((k) => +value[k].toFixed(1))
          .join(', ') +
        ')°'
      );
    return Number(value.toFixed(2)) + ' ' + Ports.types[type].unit;
  }
  function drawVariables() {
    const host = $('variables');
    host.replaceChildren();
    for (const v of variables) {
      const button = document.createElement('button');
      button.className = 'variable-chip';
      button.type = 'button';
      const kind = document.createElement('small');
      kind.textContent =
        v.type === 'pose6d' ? '6D' : Ports.types[v.type].unit || '#';
      const name = document.createElement('span');
      name.textContent = v.name;
      button.title = v.name + ' · ' + formatValue(v.type, v.value);
      button.setAttribute('aria-label', '변수 편집 · ' + v.name);
      button.append(kind, name);
      if (v.type !== 'pose6d') {
        const value = document.createElement('em');
        value.textContent = v.value;
        button.append(value);
      }
      button.onclick = () => variableEditor(v);
      host.append(button);
    }
    if (!variables.length)
      host.textContent = '여러 블록에서 사용할 자세와 설정값을 추가하세요.';
  }
  function variableEditor(existing = null) {
    modal(
      existing ? '변수 편집' : '변수 추가',
      '<form id="var-form"><div class="var-grid"><label class="field">변수 이름<input id="var-name" required maxlength="48" placeholder="예: 지정 위치 1"></label><label class="field">자료형<select id="var-type"></select></label></div><div id="var-values"></div><p id="var-error" role="alert"></p><div class="modal-actions"><button id="var-delete" class="btn" type="button">변수 삭제</button><button class="btn primary" type="submit">저장</button></div></form>',
    );
    $('modal-body').onclick = null;
    $('var-name').value = existing?.name ?? '';
    for (const [k, t] of Object.entries(Ports.types).filter(
      ([, t]) => !t.outputOnly,
    ))
      $('var-type').add(
        new Option(t.label + (t.unit ? ' (' + t.unit + ')' : ''), k),
      );
    $('var-type').value = existing?.type ?? 'pose6d';
    function valuesForm() {
      const type = $('var-type').value,
        value = existing?.type === type ? existing.value : Ports.defaults(type),
        el = $('var-values');
      el.replaceChildren();
      function numeric(k, label, v, meta) {
        const l = document.createElement('label');
        l.className = 'field';
        l.textContent = label;
        const input = document.createElement('input');
        input.name = k;
        input.type = 'number';
        input.required = true;
        input.step = meta?.step ?? 'any';
        if (meta) {
          input.min = meta.min;
          input.max = meta.max;
        }
        input.value = v;
        l.append(input);
        el.append(l);
      }
      if (type === 'pose6d') {
        const l = document.createElement('label');
        l.className = 'field var-frame';
        l.textContent = '좌표계';
        const select = document.createElement('select');
        select.name = 'frame';
        for (const [k, n] of Object.entries(Ports.frames))
          select.add(new Option(n, k));
        select.value = value.frame;
        l.append(select);
        el.append(l);
        for (const k of Policy.axes) {
          const f = fields[k];
          numeric(k, f.label + ' (' + f.unit + ')', value[k], f);
        }
      } else
        numeric(
          'value',
          Ports.types[type].label + ' (' + Ports.types[type].unit + ')',
          value,
          null,
        );
    }
    $('var-type').onchange = valuesForm;
    valuesForm();
    $('var-delete').hidden = !existing;
    $('var-delete').onclick = () => {
      variables.splice(variables.indexOf(existing), 1);
      $('modal').close();
      afterEdit();
    };
    $('var-form').onsubmit = (e) => {
      e.preventDefault();
      const name = $('var-name').value.trim(),
        type = $('var-type').value;
      const data = new FormData(e.target),
        value =
          type === 'pose6d'
            ? Object.fromEntries([
                ['frame', data.get('frame')],
                ...Policy.axes.map((k) => [k, Number(data.get(k))]),
              ])
            : Number(data.get('value'));
      const next = { name, type, value };
      if (
        !Ports.validVariable(next) ||
        variables.some((v) => v !== existing && v.name === name)
      ) {
        $('var-error').textContent =
          '고유한 이름과 유효한 값을 입력하세요. 이름에는 글자, 숫자, 공백, 밑줄, 하이픈을 사용할 수 있습니다.';
        return;
      }
      if (existing) {
        for (const { block: b } of entries()) {
          if (b.calc?.store === existing.name) b.calc.store = name;
          for (const ref of Control.refs(b))
            if (ref.kind === 'var' && ref.name === existing.name)
              ref.name = name;
        }
        Object.assign(existing, next);
      } else variables.push(next);
      $('modal').close();
      afterEdit();
    };
    $('var-name').focus();
  }
  $('add-variable').onclick = () => variableEditor();

  function picker(list = blocks, lane = null) {
    const handlers = handlerSlot(list);
    modal(
      lane ? Policy.label('arm', lane) + ' 분기에 추가할 블록' : '추가할 블록',
      '<div class="picker">' +
        Object.keys(types)
          .filter(
            (k) =>
              (!lane || k !== 'parallel') &&
              Control.isHandler(k) === handlers &&
              !(k === 'except' && list.some((b) => b.kind === 'except')),
          )
          .map((k) => entry(k, false))
          .join('') +
        '</div>',
    );
    $('modal-body').onclick = (e) => {
      const btn = e.target.closest('[data-kind]');
      if (btn) {
        $('modal').close();
        add(btn.dataset.kind, list, list.length, lane);
      }
    };
  }
  $('append').onclick = () => picker();
  $('split').onclick = () => {
    const options = blocks
      .map(
        (b, i) =>
          '<option value="' +
          i +
          '">' +
          (i + 1) +
          '. ' +
          types[b.kind].name +
          '</option>',
      )
      .join('');
    modal(
      '순차 블록을 병렬로 나누기',
      '<div class="split-form"><label>첫 분기 시작<select id="split-start">' +
        options +
        '</select></label><label>두 번째 분기 시작<select id="split-middle">' +
        options +
        '</select></label><label>마지막 블록<select id="split-end">' +
        options +
        '</select></label><label>첫 분기가 사용할 팔<select id="split-arm"><option value="right">오른팔</option><option value="left">왼팔</option></select></label></div><p id="split-summary"></p><div class="modal-actions"><button class="btn primary" id="apply-split">병렬로 묶기</button></div>',
    );
    $('modal-body').onclick = null;
    const start = blocks.findIndex(
      (b, i) => !b.branches && blocks[i + 1] && !blocks[i + 1].branches,
    );
    let end = start + 1;
    while (blocks[end + 1] && !blocks[end + 1].branches) end++;
    const first =
      blocks.slice(start, end + 1).find((b) => b.args.arm)?.args.arm ?? 'right';
    let mid = blocks.findIndex(
      (b, i) => i > start && i <= end && b.args.arm && b.args.arm !== first,
    );
    if (mid < 0) mid = start + Math.ceil((end - start + 1) / 2);
    else while (mid > start + 1 && blocks[mid - 1].kind === 'locate') mid--;
    $('split-start').value = start;
    $('split-middle').value = mid;
    $('split-end').value = end;
    $('split-arm').value = first;
    const apply = $('apply-split');
    function selection() {
      const lo = +$('split-start').value,
        mid = +$('split-middle').value,
        hi = +$('split-end').value,
        first = $('split-arm').value,
        second = first === 'right' ? 'left' : 'right';
      const branches = {
        [first]: blocks.slice(lo, mid),
        [second]: blocks.slice(mid, hi + 1),
      };
      let problem = '';
      if (lo >= mid || mid > hi)
        problem = '각 분기에 한 개 이상의 블록이 있도록 범위를 선택하세요.';
      else if (
        Policy.entries(blocks.slice(lo, hi + 1)).some((e) => e.block.branches)
      )
        problem = '순차 블록이 연속된 구간을 선택하세요.';
      else if (
        Policy.lanes.some((arm) =>
          Policy.entries(branches[arm]).some(
            ({ block: b }) => b.args.arm && b.args.arm !== arm,
          ),
        )
      )
        problem =
          '블록에 설정된 팔과 분기가 일치하도록 범위 또는 첫 분기의 팔을 바꾸세요.';
      else if (entries().length >= 80)
        problem = '병렬 분기를 추가하려면 한 개의 블록 자리가 필요합니다.';
      apply.disabled = !!problem;
      $('split-summary').textContent =
        problem ||
        Policy.label('arm', first) +
          ' ' +
          (lo + 1) +
          '–' +
          mid +
          '번  /  ' +
          Policy.label('arm', second) +
          ' ' +
          (mid + 1) +
          '–' +
          (hi + 1) +
          '번';
      return { lo, hi, branches, problem };
    }
    $('modal-body')
      .querySelectorAll('select')
      .forEach((el) => (el.onchange = selection));
    selection();
    apply.onclick = () => {
      const { lo, hi, branches, problem } = selection();
      if (problem) return;
      const g = Policy.block('parallel');
      g.branches = branches;
      blocks.splice(lo, hi - lo + 1, g);
      selected = g.id;
      $('modal').close();
      afterEdit();
    };
  };
  $('import').onclick = () => {
    modal(
      '모델 코드 불러오기',
      '<p>모델이 작성한 Python 코드를 붙여넣거나 예제를 선택하세요. 지원하는 robot API 호출을 위에서부터 블록으로 변환합니다.</p><div class="example-choices"><button data-ex="small">소형 링 예제</button><button data-ex="large">대형 링 예제</button><button data-ex="duo">양팔 순차 조립</button><button data-ex="parallel">양팔 병렬 조립</button><button data-ex="control">상태 읽기·제어 흐름</button><button data-ex="error">오류 처리 · 0 나눗셈</button></div><textarea id="source" spellcheck="false" aria-label="모델이 작성한 Python 코드"></textarea><div class="error" id="parse-error" role="alert"></div><div class="modal-actions"><button class="btn primary" id="convert">' +
        ico('nodes', 15) +
        '블록으로 변환</button></div>',
    );
    $('modal-body').onclick = null;
    $('source').value = editCode;
    document.querySelectorAll('[data-ex]').forEach(
      (btn) =>
        (btn.onclick = () => {
          const ex = Policy.example(btn.dataset.ex);
          $('source').value = Policy.code(ex.blocks, ex.variables);
          $('parse-error').textContent = '';
        }),
    );
    $('convert').onclick = () => {
      try {
        const imported = Policy.parseDocument($('source').value);
        const issues = Ports.issues(imported.blocks, imported.variables);
        if (issues.length) throw Error(issues[0].label);
        blocks = imported.blocks;
        variables = imported.variables;
        selected = blocks[0]?.id;
        $('modal').close();
        afterEdit();
        showPane('workspace');
        setView('graph');
        msg(entries().length + '개 블록으로 변환했습니다.');
      } catch (e) {
        $('parse-error').textContent = e.message;
      }
    };
  };
  $('help').onclick = () => {
    modal(
      'Policy Studio 사용 안내',
      '<ol class="help-list"><li>모델 코드를 불러오거나 M80 예제로 시작하세요.</li><li>라이브러리에서 블록을 추가하고 오른쪽에서 설정과 순서를 바꾸세요. 블록을 끌어 순서를 바꿀 수도 있습니다. 양팔 작업은 편집기의 ‘병렬로 나누기’로 묶거나 라이브러리의 ‘병렬 분기’에서 시작하세요.</li><li>컴파일하면 Python 코드와 재생할 동작이 갱신됩니다.</li><li>재생 버튼으로 동작을 확인하세요. 3D 뷰를 드래그하면 회전하고 스크롤하면 확대합니다.</li></ol><p>편집 내용은 이 브라우저에 저장됩니다. 미리보기는 기구학 모델로 재생되며 실제 로봇을 구동하지 않습니다.</p>',
    );
    $('modal-body').onclick = null;
  };
  function pause() {
    playing = false;
    cancelAnimationFrame(frameID);
    lastStamp = 0;
  }
  function drawPlayer() {
    const active = Workcell.frame(plan, pos);
    const changed = dirty(),
      empty = !plan.spans.length;
    const blocking = plan.issues.find((i) => !i.runtime);
    const unavailable =
      changed || empty || !webgl || plan.checking || !!blocking;
    const trace = $('fault-info');
    const recovery = plan.recoveries.findLast(
      (e) => pos === 0 || e.time <= pos,
    );
    trace.hidden = changed || !recovery;
    if (!trace.hidden)
      trace.textContent =
        (pos === 0 ? '미리보기 · ' : '') +
        recovery.type +
        ' → ' +
        recovery.kind +
        ' · ' +
        recovery.label;
    $('play').disabled = unavailable;
    $('seek').disabled = unavailable;
    $('reset').disabled = changed || empty;
    $('camera-reset').disabled = !webgl;
    $('play').innerHTML = ico(playing ? 'pause' : 'play', 14);
    $('play').setAttribute(
      'aria-label',
      playing ? '일시 정지' : '시뮬레이션 재생',
    );
    $('play').title = $('play').getAttribute('aria-label');
    $('time').textContent =
      pos.toFixed(1) + ' / ' + plan.total.toFixed(1) + 's';
    $('seek').value = plan.total ? Math.round((pos / plan.total) * 1000) : 0;
    $('sim-state').textContent = changed
      ? '컴파일 대기'
      : blocking
        ? blocking.label
        : plan.fault && (empty || pos >= plan.total)
          ? '실행 중단 · ' + plan.fault.label
          : empty
            ? Object.keys(plan.decisions).length
              ? '실행할 동작 없음'
              : '블록 없음'
            : !webgl
              ? '3D 재생 미지원'
              : plan.checking
                ? '입력 이미지 확인 중…'
                : pos === 0
                  ? '재생 준비'
                  : pos >= plan.total
                    ? '재생 완료'
                    : active
                        .map(
                          (b) =>
                            (b.lane ? Policy.label('arm', b.lane) + ' ' : '') +
                            types[b.kind].name +
                            (b.detail ? ' · ' + b.detail : ''),
                        )
                        .join(' / ') + (playing ? ' 실행 중' : ' · 일시 정지');
    if (
      pos > 0 &&
      pos < plan.total &&
      !changed &&
      active.length === 1 &&
      active[0].lane &&
      !plan.issues.length
    ) {
      const waiting = active[0].lane === 'right' ? 'left' : 'right';
      $('sim-state').textContent +=
        ' / ' + Policy.label('arm', waiting) + ' 합류 대기';
    }
    const ids = new Set(
      pos > 0 && pos < plan.total && !changed ? active.map((b) => b.id) : [],
    );
    document
      .querySelectorAll('#flow .step')
      .forEach((li) => li.classList.toggle('running', ids.has(li.dataset.id)));
  }
  function tick(stamp) {
    if (!playing) return;
    if (lastStamp) pos = Math.min(plan.total, pos + (stamp - lastStamp) / 1000);
    lastStamp = stamp;
    if (pos >= plan.total) pause();
    drawPlayer();
    if (playing) frameID = requestAnimationFrame(tick);
  }
  $('play').onclick = () => {
    if (playing) {
      pause();
      drawPlayer();
      return;
    }
    if (pos >= plan.total) pos = 0;
    playing = true;
    frameID = requestAnimationFrame(tick);
    drawPlayer();
  };
  $('seek').oninput = () => {
    pause();
    pos = (plan.total * Number($('seek').value)) / 1000;
    drawPlayer();
  };
  $('reset').onclick = () => {
    pause();
    pos = 0;
    drawPlayer();
  };
  $('camera-reset').onclick = () => {
    Workcell.resetView();
    Workcell.draw();
  };
  async function verifyInputs(program, currentPlan, values = variables) {
    const sensors = Policy.entries(program)
      .map((e) => e.block)
      .filter((b) => b.kind === 'locate');
    if (!sensors.length) return;
    // An image failure can enter a handler which performs another recognition.
    const snapshot = structuredClone(program),
      inputs = structuredClone(values);
    const candidates = structuredClone(sensors),
      checked = new Set(),
      failures = {};
    let analyzed = currentPlan;
    currentPlan.checking = true;
    while (plan === currentPlan) {
      const executed = new Set(
        analyzed.spans.filter((sp) => sp.kind === 'locate').map((sp) => sp.id),
      );
      const pending = candidates.filter(
        (b) => executed.has(b.id) && !checked.has(b.id),
      );
      if (!pending.length) break;
      const results = await Promise.all(
        pending.map((b) => Vision.evaluate(b.args)),
      );
      if (plan !== currentPlan) return;
      let failed = false;
      results.forEach((r, i) => {
        const id = pending[i].id;
        checked.add(id);
        if (!r.matched) {
          failures[id] = r.message ?? '입력 이미지에서 샘플을 찾지 못했습니다.';
          failed = true;
        }
      });
      if (!failed) break;
      analyzed = Workcell.plan(snapshot, inputs, failures);
    }
    if (plan !== currentPlan) return;
    currentPlan.checking = false;
    if (analyzed !== currentPlan) {
      plan = analyzed;
      if (!dirty()) {
        preview = plan;
        graph();
        settings();
      }
    }
    status();
    drawPlayer();
  }
  $('compile').onclick = () => {
    pause();
    const nextPlan = Workcell.plan(blocks, variables);
    const issue = nextPlan.issues.find((x) => x.input && !x.runtime);
    if (issue) {
      msg(issue.label);
      $('compile-status').textContent = issue.label;
      if (lookup(issue.id)) choose(issue.id, false);
      return;
    }
    compiled = editCode;
    compiledBlocks = blocks;
    plan = nextPlan;
    verifyInputs(blocks, plan);
    pos = 0;
    status();
    drawPlayer();
    save();
    msg('Python 코드 생성 · ' + entries().length + '개 블록');
  };
  verifyInputs(
    compiledBlocks,
    plan,
    compiled === editCode ? variables : stored.variables,
  );
  catalog();
  graph();
  settings();
  status();
  drawPlayer();
})();
