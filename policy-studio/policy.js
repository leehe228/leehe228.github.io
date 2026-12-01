'use strict';
const Policy = (() => {
  const select = (label, choices) => ({ label, choices });
  const number = (label, unit, min, max, step) => ({
    label,
    unit,
    min,
    max,
    step,
  });
  const axes = ['x', 'y', 'z', 'rx', 'ry', 'rz'];
  const fields = {
    error_type: select('처리할 오류', {
      ZeroDivisionError: '0으로 나눔 (ZeroDivisionError)',
      ValueError: '잘못된 값 (ValueError)',
      LookupError: '부품 인식 실패 (LookupError)',
      RuntimeError: '로봇 동작 실패 (RuntimeError)',
    }),
    report: select('읽을 상태', {
      both: 'TCP 자세 + 관절각',
      pose: 'TCP 6D 자세',
      joints: '관절각 J1–J7',
    }),
    camera: select('입력 카메라', {
      d435_1: 'D435 1',
      d435_2: 'D435 2',
      d435_3: 'D435 3',
      d435_4: 'D435 4',
    }),
    image: { label: '입력 이미지', builtin: 'camera_frame' },
    sample: { label: '인식 샘플', builtin: 'part_template' },
    ...Object.fromEntries(
      axes.map((key, i) => [
        key,
        i < 3
          ? number(key.toUpperCase(), 'mm', -2000, 2000, 0.1)
          : number(key[0].toUpperCase() + key[1], '°', -360, 360, 0.1),
      ]),
    ),
    force: number('파지 힘', 'N', 0.1, 100, 0.1),
    closing_speed: number('닫힘 속도', 'mm/s', 1, 150, 0.1),
    arm: select('사용할 팔', { left: '왼팔', right: '오른팔' }),
    part: select('대상 부품', { small_ring: '소형 링', large_ring: '대형 링' }),
    target: select('목표 위치', {
      shelf: '부품 선반',
      jig: '조립 지그',
      home: '대기 위치',
      pose: '6D 좌표 직접 입력',
      input: '자세 입력 연결',
    }),
    speed: number('이동 속도', 'mm/s', 10, 500, 1),
    height: number('접근 높이', 'mm', 0, 120, 1),
    width: number('파지 폭', 'mm', 0, 80, 0.1),
    max_force: number('최대 삽입 힘', 'N', 0.1, 100, 0.1),
    offset_z: number('Z 오프셋', 'mm', -1000, 1000, 0.1),
    depth: number('삽입 깊이', 'mm', 1, 25, 1),
    seconds: number('대기 시간', 's', 0.1, 10, 0.1),
  };
  const groups = {
    sense: '인식',
    motion: '이동',
    hand: '조작',
    control: '제어',
  };
  const lanes = ['right', 'left'];
  const types = {
    locate: {
      name: '부품 인식',
      group: 'sense',
      icon: 'scan',
      defaults: {
        part: 'small_ring',
        camera: 'd435_1',
        image: 'camera_frame',
        sample: 'part_template',
      },
    },
    move_to: {
      name: '목표 위치로 이동',
      group: 'motion',
      icon: 'move',
      defaults: { arm: 'right', target: 'shelf', speed: 180, height: 35 },
    },
    home: {
      name: '대기 위치로 복귀',
      group: 'motion',
      icon: 'home',
      defaults: { arm: 'right', speed: 180 },
    },
    grasp: {
      name: '그리퍼 파지',
      group: 'hand',
      icon: 'grasp',
      defaults: { arm: 'right', force: 20, closing_speed: 45, width: 24 },
    },
    insert: {
      name: '부품 삽입',
      group: 'hand',
      icon: 'insert',
      defaults: { arm: 'right', depth: 12, max_force: 20 },
    },
    release: {
      name: '그리퍼 열기',
      group: 'hand',
      icon: 'release',
      defaults: { arm: 'right' },
    },
    parallel: {
      name: '병렬 분기',
      group: 'control',
      icon: 'nodes',
      defaults: {},
    },
    try: {
      name: 'try · 오류 감시',
      group: 'control',
      icon: 'scan',
      defaults: {},
    },
    catch: {
      name: 'catch · 지정 오류 처리',
      group: 'control',
      icon: 'nodes',
      defaults: { error_type: 'ZeroDivisionError' },
    },
    except: {
      name: 'except · 기타 오류 처리',
      group: 'control',
      icon: 'nodes',
      defaults: {},
    },
    condition: {
      name: '조건문',
      group: 'control',
      icon: 'nodes',
      defaults: {},
    },
    repeat: { name: '반복문', group: 'control', icon: 'reset', defaults: {} },
    calculate: { name: '연산', group: 'control', icon: 'plus', defaults: {} },
    read_state: {
      name: '로봇 상태 읽기',
      group: 'control',
      icon: 'sliders',
      defaults: { arm: 'right', report: 'both' },
    },
    wait: {
      name: '시간 대기',
      group: 'control',
      icon: 'clock',
      defaults: { seconds: 1 },
    },
  };
  let serial = 0;
  function block(kind, args = {}) {
    if (kind === 'parallel')
      return {
        id: 'b' + ++serial,
        kind,
        args: {},
        branches: { right: [], left: [] },
      };
    const values = { ...types[kind].defaults, ...args };
    if (kind === 'move_to' && ['pose', 'input'].includes(values.target))
      delete values.height;
    if (values.target === 'input') values.offset_z ??= 0;
    return { id: 'b' + ++serial, kind, args: values, ...Control.initial(kind) };
  }
  function sample(alt = false) {
    const arm = alt ? 'left' : 'right';
    return [
      block('locate', { part: alt ? 'large_ring' : 'small_ring' }),
      block('move_to', { arm }),
      block('grasp', { arm, width: alt ? 42 : 24 }),
      block('move_to', { arm, target: 'jig', speed: 150 }),
      block('insert', { arm }),
      block('release', { arm }),
    ];
  }
  function check(field, value) {
    const f = fields[field];
    if (f.builtin)
      return (
        typeof value === 'string' &&
        (value === f.builtin || /^img_[a-f0-9]{64}$/.test(value))
      );
    return f.choices
      ? Object.hasOwn(f.choices, value) && typeof value === 'string'
      : typeof value === 'number' &&
          Number.isFinite(value) &&
          value >= f.min &&
          value <= f.max &&
          Math.abs(
            (value - f.min) / f.step - Math.round((value - f.min) / f.step),
          ) < 1e-6;
  }
  function entries(blocks) {
    const result = [];
    function visit(list, parent = null, lane = null) {
      list.forEach((block, index) => {
        result.push({ block, list, index, parent, lane });
        if (block.branches)
          for (const side of lanes) visit(block.branches[side], block, side);
        if (block.sections)
          for (const section of Object.values(block.sections))
            visit(section, block, lane);
      });
    }
    visit(blocks);
    return result;
  }
  function duo(parallel = false) {
    const group = block('parallel');
    for (const arm of lanes)
      group.branches[arm] = [...sample(arm === 'left'), block('home', { arm })];
    return parallel
      ? [group]
      : [...group.branches.right, ...group.branches.left];
  }
  function example(name = 'small') {
    if (name === 'error') {
      const guard = block('try'),
        handler = block('catch'),
        fallback = block('except');
      const divide = block('calculate');
      Object.assign(divide.calc, {
        left: 30,
        op: '/',
        right: { kind: 'var', name: '부품 수' },
      });
      guard.sections.attempt.push(block('move_to'), divide, block('grasp'));
      handler.sections.recover.push(block('home'));
      fallback.sections.recover.push(block('wait'));
      guard.sections.handlers.push(handler, fallback);
      return {
        blocks: [guard, block('read_state', { report: 'pose' })],
        variables: [{ name: '부품 수', type: 'number', value: 0 }],
      };
    }
    if (name === 'control') return Control.example(block);
    const blocks = ['parallel', 'duo'].includes(name)
      ? duo(name === 'parallel')
      : sample(name === 'large');
    const variables = [
      { name: '대기 자세 1', type: 'pose6d', value: Ports.defaults('pose6d') },
      { name: '접근 속도', type: 'speed', value: 180 },
      { name: '삽입 힘 한계', type: 'force', value: 20 },
    ];
    let detection;
    for (const { block: b } of entries(blocks)) {
      if (b.kind === 'locate') {
        detection = b;
        b.out = label('part', b.args.part) + ' 인식';
      }
      if (b.kind === 'move_to' && b.args.target === 'shelf') {
        b.args.target = 'input';
        delete b.args.height;
        b.args.offset_z = 30;
        b.bindings = {
          pose: { kind: 'out', name: detection.out, port: 'grasp_pose' },
          speed: { kind: 'var', name: '접근 속도' },
        };
      }
      if (b.kind === 'insert')
        b.bindings = { max_force: { kind: 'var', name: '삽입 힘 한계' } };
    }
    return { blocks, variables };
  }
  function code(blocks, variables = []) {
    const lines = [],
      all = entries(blocks);
    if (all.some((e) => e.block.branches))
      lines.push('from concurrent.futures import ThreadPoolExecutor', '');
    lines.push('def policy(robot):');
    if (
      variables.length ||
      all.some(
        (e) =>
          Control.refs(e.block).some((r) => r.kind === 'var') ||
          e.block.calc?.store,
      )
    )
      lines.push('    variables = {}');
    for (const v of variables)
      lines.push(
        '    variables[' +
          JSON.stringify(v.name) +
          '] = ' +
          JSON.stringify({ type: v.type, value: v.value }),
      );
    if (
      all.some(
        (e) =>
          e.block.out || Control.refs(e.block).some((r) => r.kind === 'out'),
      )
    )
      lines.push('    outputs = {}');
    if (all.some((e) => e.block.bindings?.pose))
      lines.push(
        '    def offset_z(pose, mm):',
        '        return {**pose, "z": pose["z"] + mm}',
      );
    if (all.some((e) => e.block.calc?.mode === 'pose'))
      lines.push(
        '    def translate(pose, axis, mm):',
        '        return {**pose, axis: pose[axis] + mm}',
      );
    const countGuard = all.some(
      (e) =>
        e.block.kind === 'repeat' &&
        e.block.mode === 'count' &&
        typeof e.block.count !== 'number',
    );
    if (countGuard)
      lines.push(
        '    def repeat_count(n):',
        '        if n < 0 or int(n) != n:',
        '            raise ValueError("invalid repeat count")',
        '        return int(n)',
      );
    const call = (b, lane = null) => {
      const args =
        lane && b.kind === 'locate' ? { ...b.args, arm: lane } : b.args;
      const value = (k) =>
        b.bindings?.[k]
          ? Ports.refCode(b.bindings[k])
          : JSON.stringify(args[k]);
      const pairs = Object.keys(args)
        .filter((k) => k !== 'offset_z' || !b.bindings?.pose)
        .map((k) => k + '=' + value(k));
      if (b.bindings?.pose)
        pairs.push(
          'pose=offset_z(' +
            Ports.refCode(b.bindings.pose) +
            ', ' +
            value('offset_z') +
            ')',
        );
      return (
        (b.out ? 'outputs[' + JSON.stringify(b.out) + '] = ' : '') +
        'robot.' +
        b.kind +
        '(' +
        pairs.join(', ') +
        ')'
      );
    };
    let group = 0;
    function emit(list, indent, lane) {
      const line = (text) => lines.push(indent + text);
      if (!list.length) line('pass');
      for (const b of list) {
        if (b.branches) {
          const id = ++group;
          for (const side of lanes) {
            line('def ' + side + '_' + id + '():');
            emit(b.branches[side], indent + '    ', side);
          }
          line('with ThreadPoolExecutor(max_workers=2) as pool:');
          for (const side of lanes)
            line('    ' + side + '_job = pool.submit(' + side + '_' + id + ')');
          for (const side of lanes) line('    ' + side + '_job.result()');
        } else if (b.kind === 'try') {
          line('try:');
          emit(b.sections.attempt, indent + '    ', lane);
          for (const h of b.sections.handlers) {
            line(
              'except ' +
                (h.kind === 'catch' ? h.args.error_type : 'Exception') +
                ':',
            );
            emit(h.sections.recover, indent + '    ', lane);
          }
          if (!b.sections.handlers.length) {
            line('except Exception:');
            line('    raise');
          }
        } else if (b.kind === 'condition') {
          line('if ' + Control.testCode(b.test) + ':');
          emit(b.sections.yes, indent + '    ', lane);
          if (b.sections.no.length) {
            line('else:');
            emit(b.sections.no, indent + '    ', lane);
          }
        } else if (b.kind === 'repeat') {
          line(
            b.mode === 'count'
              ? 'for _ in range(' +
                  (typeof b.count === 'number'
                    ? Control.operandCode(b.count)
                    : 'repeat_count(' + Control.operandCode(b.count) + ')') +
                  '):'
              : 'while not (' + Control.testCode(b.test) + '):',
          );
          emit(b.sections.body, indent + '    ', lane);
        } else if (b.calc) Control.calcCode(b).forEach(line);
        else line(call(b, lane));
      }
    }
    emit(blocks, '    ', null);
    return lines.join('\n');
  }
  function parseCall(line, fail, lane) {
    const assignment = line.match(/^outputs\["([^"]+)"\]\s*=\s*(.+)$/);
    if (assignment && !Ports.safeName(assignment[1]))
      fail('출력 이름을 확인하세요.');
    const m = (assignment ? assignment[2] : line).match(
      /^robot\.(\w+)\((.*)\)$/,
    );
    if (
      !m ||
      !Object.hasOwn(types, m[1]) ||
      [
        'parallel',
        'condition',
        'repeat',
        'calculate',
        'try',
        'catch',
        'except',
      ].includes(m[1])
    )
      fail('지원하는 robot API 호출을 입력해 주세요.');
    const args = {},
      bindings = {},
      seen = new Set(),
      defaults = types[m[1]].defaults;
    function literalOrRef(k, raw) {
      const ref = Ports.parseRef(raw);
      if (ref && Object.hasOwn(Ports.inputTypes, k)) {
        bindings[k] = ref;
        return;
      }
      const v = raw.match(/^(?:"(\w+)"|'(\w+)'|(-?\d+(?:\.\d+)?))$/);
      if (!v) fail('지원하는 값 또는 변수·출력 참조를 입력해 주세요.');
      const val = v[1] ?? v[2] ?? Number(v[3]);
      if (!check(k, val)) fail(fields[k].label + ' 값이 범위를 벗어났습니다.');
      args[k] = val;
    }
    for (const pair of Ports.argumentsList(m[2], fail)) {
      const kv = pair.match(/^(\w+)\s*=\s*(.+)$/);
      if (!kv || seen.has(kv[1])) fail('인수 이름이나 형식을 확인해 주세요.');
      const [, k, raw] = kv;
      seen.add(k);
      if (m[1] === 'move_to' && k === 'pose') {
        const wrapped = raw.match(/^offset_z\((.*)\)$/);
        const parts = wrapped
          ? Ports.argumentsList(wrapped[1], fail)
          : [raw, '0'];
        const ref = Ports.parseRef(parts[0]);
        if (parts.length !== 2 || !ref || seen.has('offset_z'))
          fail('자세 입력과 Z 오프셋을 확인하세요.');
        bindings.pose = ref;
        seen.add('offset_z');
        literalOrRef('offset_z', parts[1]);
        continue;
      }
      if (
        !Object.hasOwn(defaults, k) &&
        !(lane && m[1] === 'locate' && k === 'arm') &&
        !(m[1] === 'move_to' && [...axes, 'offset_z'].includes(k))
      )
        fail('지원하지 않는 인수입니다.');
      literalOrRef(k, raw);
    }
    if (bindings.pose) {
      if (args.target && args.target !== 'input')
        fail('연결된 자세의 목표는 input입니다.');
      args.target = 'input';
    }
    if (
      (seen.has('offset_z') && args.target !== 'input') ||
      (args.target === 'input' &&
        (seen.has('height') || axes.some((k) => seen.has(k))))
    )
      fail('연결된 자세에는 Z 오프셋을 사용하세요.');
    if (
      m[1] === 'move_to' &&
      (args.target === 'pose' || axes.some((k) => Object.hasOwn(args, k)))
    ) {
      if (!axes.every((k) => Object.hasOwn(args, k)))
        fail('6D 좌표에는 x, y, z, rx, ry, rz가 모두 필요합니다.');
      if (args.target && args.target !== 'pose')
        fail('6D 좌표의 목표 위치는 pose로 지정하세요.');
      if ('height' in args) fail('6D 좌표에서는 TCP의 최종 Z 값을 입력하세요.');
      args.target = 'pose';
    }
    if (lane) {
      if (args.arm && args.arm !== lane)
        fail('블록의 팔과 병렬 분기의 팔이 다릅니다.');
      if (m[1] === 'locate') delete args.arm;
      else if ('arm' in defaults) args.arm = lane;
    }
    const b = block(m[1], args);
    if (assignment) b.out = assignment[1];
    if (Object.keys(bindings).length) b.bindings = bindings;
    return b;
  }
  function parseDocument(src) {
    const rows = src
      .split(/\r?\n/)
      .map((raw, i) => {
        const line = raw.split('#')[0].replace(/\t/g, '    ').trimEnd();
        return {
          text: line.trimStart(),
          indent: line.length - line.trimStart().length,
          num: i + 1,
        };
      })
      .filter((r) => r.text);
    let pos = 0,
      count = 0;
    const out = [],
      variables = [];
    const row = () => rows[pos];
    const fail = (msg) => {
      throw Error((row()?.num ?? (rows.at(-1)?.num ?? 0) + 1) + '행 · ' + msg);
    };
    const take = (txt, indent) => {
      if (row()?.text !== txt || row().indent !== indent)
        fail(txt + ' 형식을 확인해 주세요.');
      pos++;
    };
    if (row()?.text === 'from concurrent.futures import ThreadPoolExecutor')
      take(row().text, 0);
    const wrapped = row()?.text === 'def policy(robot):';
    if (wrapped) take('def policy(robot):', 0);
    const base = row()?.indent ?? 0;
    if (!row() || (wrapped && !base))
      fail('함수 본문이나 로봇 호출을 입력하세요.');
    function reserve() {
      if (++count > 80) fail('최대 80개 블록까지 불러올 수 있습니다.');
    }
    if (row()?.text === 'variables = {}') {
      take(row().text, base);
      while (row()?.text.startsWith('variables[')) {
        const declaration = row().text.match(
          /^variables\["([^"]+)"\]\s*=\s*(.+)$/,
        );
        if (!declaration || row().indent !== base)
          fail('변수 선언 형식을 확인하세요.');
        let data;
        try {
          data = JSON.parse(declaration[2]);
        } catch {
          fail('변수 값 형식을 확인하세요.');
        }
        const v = {
          name: declaration[1],
          type: data?.type,
          value: data?.value,
        };
        if (!Ports.validVariable(v) || variables.some((x) => x.name === v.name))
          fail('변수 이름, 자료형 또는 값이 올바르지 않습니다.');
        variables.push(v);
        pos++;
      }
    }
    if (row()?.text === 'outputs = {}') take(row().text, base);
    if (row()?.text === 'def offset_z(pose, mm):') {
      take(row().text, base);
      if (!row() || row().indent <= base)
        fail('Z 오프셋 함수 본문이 필요합니다.');
      take('return {**pose, "z": pose["z"] + mm}', row().indent);
    }
    if (row()?.text === 'def translate(pose, axis, mm):') {
      take(row().text, base);
      if (!(row()?.indent > base)) fail('좌표 이동 함수 본문이 필요합니다.');
      take('return {**pose, axis: pose[axis] + mm}', row().indent);
    }
    if (row()?.text === 'def repeat_count(n):') {
      take(row().text, base);
      const inner = row()?.indent;
      if (!(inner > base)) fail('반복 횟수 함수 본문이 필요합니다.');
      take('if n < 0 or int(n) != n:', inner);
      if (!(row()?.indent > inner)) fail('반복 횟수 검사 본문이 필요합니다.');
      take('raise ValueError("invalid repeat count")', row().indent);
      take('return int(n)', inner);
    }
    function nested(indent, lane) {
      if (!(row()?.indent > indent)) fail('들여쓴 본문이 필요합니다.');
      return readList(row().indent, lane);
    }
    function readList(indent, lane) {
      const list = [];
      if (row()?.text === 'pass') {
        take('pass', indent);
        return list;
      }
      while (row()?.indent === indent) {
        reserve();
        const text = row().text;
        const def = /^def right_(\d+)\(\):$/.exec(text);
        if (def) {
          if (lane) fail('팔 분기에 병렬 분기를 중첩할 수 없습니다.');
          const g = block('parallel');
          for (const side of lanes) {
            take('def ' + side + '_' + def[1] + '():', indent);
            g.branches[side] = nested(indent, side);
          }
          take('with ThreadPoolExecutor(max_workers=2) as pool:', indent);
          const inside = row()?.indent;
          if (!(inside > indent)) fail('병렬 실행 본문을 입력하세요.');
          for (const side of lanes)
            take(
              side + '_job = pool.submit(' + side + '_' + def[1] + ')',
              inside,
            );
          for (const side of lanes) take(side + '_job.result()', inside);
          list.push(g);
          continue;
        }
        if (text === 'try:') {
          const guard = block('try');
          pos++;
          guard.sections.attempt = nested(indent, lane);
          let hasClause = false,
            fallback = false;
          while (row()?.indent === indent && /^except\b/.test(row().text)) {
            const match = /^except(?: (\w+))?:$/.exec(row().text);
            const name = match?.[1] ?? 'Exception';
            if (
              !match ||
              fallback ||
              (name !== 'Exception' && !check('error_type', name))
            )
              fail(
                '지원하는 오류 유형을 선택하고 기본 except는 마지막에 두세요.',
              );
            hasClause = true;
            fallback = name === 'Exception';
            pos++;
            if (
              fallback &&
              row()?.indent > indent &&
              row().text === 'raise' &&
              !guard.sections.handlers.length
            ) {
              pos++;
              break;
            }
            reserve();
            const h = fallback
              ? block('except')
              : block('catch', { error_type: name });
            h.sections.recover = nested(indent, lane);
            guard.sections.handlers.push(h);
          }
          if (!hasClause) fail('try에 except 절이 필요합니다.');
          list.push(guard);
          continue;
        }
        const cond = /^if (.+):$/.exec(text),
          count = /^for (?:_|[a-zA-Z]\w*) in range\((.+)\):$/.exec(text),
          until = /^while not \((.+)\):$/.exec(text);
        if (cond || count || until) {
          const b = block(cond ? 'condition' : 'repeat');
          if (count)
            b.count = Control.parseOperand(
              /^repeat_count\((.*)\)$/.exec(count[1])?.[1] ?? count[1],
              fail,
            );
          else b.test = Control.parseTest((cond ?? until)[1], fail);
          if (until) b.mode = 'until';
          pos++;
          b.sections[cond ? 'yes' : 'body'] = nested(indent, lane);
          if (cond && row()?.indent === indent && row().text === 'else:') {
            pos++;
            b.sections.no = nested(indent, lane);
          }
          list.push(b);
          continue;
        }
        const calc = Control.parseCalc(
          text,
          rows[pos + 1]?.indent === indent ? rows[pos + 1].text : null,
          fail,
          block,
        );
        list.push(calc ?? parseCall(text, fail, lane));
        pos += calc?.calc.store ? 2 : 1;
      }
      return list;
    }
    out.push(...readList(base, null));
    if (row()) fail('블록 들여쓰기를 확인하세요.');
    return { blocks: out, variables };
  }
  function parse(src) {
    return parseDocument(src).blocks;
  }
  function label(k, v) {
    return fields[k].choices?.[v] ?? v + ' ' + fields[k].unit;
  }
  function brief(b) {
    const a = b.args;
    const input = (k) =>
      b.bindings?.[k] ? Ports.refLabel(b.bindings[k]) : label(k, a[k]);
    switch (b.kind) {
      case 'try':
        return '오류 시 본문 중단';
      case 'catch':
        return b.args.error_type;
      case 'except':
        return '남은 오류';
      case 'locate':
        return input('part') + ' · ' + input('camera');
      case 'move_to':
        return (
          input('arm') +
          ' · ' +
          (b.bindings?.pose ? Ports.refLabel(b.bindings.pose) : input('target'))
        );
      case 'grasp':
        return input('width') + ' · ' + input('force');
      case 'insert':
        return input('depth') + ' · 최대 ' + input('max_force');
      case 'home':
      case 'release':
      case 'read_state':
        return input('arm');
      case 'wait':
        return input('seconds');
      case 'parallel':
        return '오른팔 · 왼팔';
      case 'condition':
        return b.test.terms.length === 1
          ? Control.termText(b.test.terms[0], Control.describe)
          : '조건 ' +
              b.test.terms.length +
              '개 · ' +
              (b.test.join === 'and' ? '모두 만족' : '하나 이상 만족');
      case 'repeat':
        return b.mode === 'count'
          ? Control.describe(b.count) + '회'
          : '조건을 만족할 때까지';
      case 'calculate':
        return b.calc.mode === 'pose'
          ? b.calc.axis.toUpperCase() + '축 이동'
          : Control.describe(b.calc.left) +
              ' ' +
              b.calc.op +
              ' ' +
              Control.describe(b.calc.right);
    }
  }
  return {
    fields,
    entries,
    duo,
    lanes,
    axes,
    types,
    groups,
    block,
    sample,
    code,
    parse,
    parseDocument,
    example,
    check,
    label,
    brief,
  };
})();
