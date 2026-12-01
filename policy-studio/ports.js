'use strict';
const Ports = (() => {
  const types = {
    number: { label: '수치', unit: '' },
    joints: { label: '관절각 J1–J7', unit: '°', outputOnly: true },
    pose6d: { label: '6D 자세', unit: '' },
    force: { label: '힘', unit: 'N' },
    speed: { label: '속도', unit: 'mm/s' },
    length: { label: '거리', unit: 'mm' },
    time: { label: '시간', unit: 's' },
  };
  const frames = {
    right_base: '오른팔 FR3 베이스',
    left_base: '왼팔 FR3 베이스',
    world: '워크셀',
  };
  const inputTypes = {
    pose: 'pose6d',
    force: 'force',
    max_force: 'force',
    speed: 'speed',
    closing_speed: 'speed',
    height: 'length',
    width: 'length',
    depth: 'length',
    offset_z: 'length',
    seconds: 'time',
  };
  const ports = {
    joints: { name: '관절 상태', type: 'joints' },
    number_result: { name: '연산 결과', type: 'number' },
    pose_result: { name: '계산한 자세', type: 'pose6d' },
    part_pose: { name: '부품 자세', type: 'pose6d' },
    grasp_pose: { name: '파지 자세', type: 'pose6d' },
    tcp_pose: { name: 'TCP 자세', type: 'pose6d' },
    jaw_width: { name: '최종 폭', type: 'length' },
    elapsed: { name: '경과 시간', type: 'time' },
  };
  const outputs = {
    read_state: ['tcp_pose', 'joints'],
    locate: ['part_pose', 'grasp_pose'],
    move_to: ['tcp_pose'],
    home: ['tcp_pose'],
    grasp: ['jaw_width'],
    insert: ['tcp_pose'],
    release: ['jaw_width'],
    wait: ['elapsed'],
  };
  function outputsFor(b) {
    if (b.kind === 'read_state' && b.args.report !== 'both')
      return [b.args.report === 'pose' ? 'tcp_pose' : 'joints'];
    if (b.kind === 'calculate')
      return [b.calc.mode === 'pose' ? 'pose_result' : 'number_result'];
    return outputs[b.kind] ?? [];
  }
  function safeName(name) {
    return (
      typeof name === 'string' &&
      /^[\p{L}\p{N}_][\p{L}\p{N}_ -]{0,47}$/u.test(name) &&
      name === name.trim() &&
      !Object.hasOwn(Object.prototype, name) &&
      name !== 'prototype'
    );
  }
  function defaults(type) {
    if (type === 'pose6d')
      return {
        frame: 'right_base',
        x: 520,
        y: 50,
        z: 230,
        rx: 180,
        ry: 0,
        rz: 0,
      };
    return { number: 0, force: 20, speed: 180, length: 30, time: 1 }[type];
  }
  function validVariable(v) {
    if (!safeName(v?.name) || !Object.hasOwn(types, v.type)) return false;
    if (types[v.type].outputOnly) return false;
    const value = v.value;
    if (v.type === 'pose6d')
      return (
        !!value &&
        Object.hasOwn(frames, value.frame) &&
        Object.keys(value).length === 7 &&
        Policy.axes.every((k) => Policy.check(k, value[k]))
      );
    return typeof value === 'number' && Number.isFinite(value);
  }
  function eligible(blocks, id) {
    // Only producers guaranteed to execute before the consumer are in scope.
    let found;
    function walk(list, inherited) {
      const visible = [...inherited];
      for (const b of list) {
        if (b.id === id) {
          found = visible.slice();
          break;
        }
        if (b.branches) {
          const exports = [];
          for (const lane of Policy.lanes)
            exports.push(
              ...walk(b.branches[lane], visible).slice(visible.length),
            );
          visible.push(...exports);
        } else if (b.sections) {
          for (const section of Object.values(b.sections))
            walk(section, visible);
        } else visible.push(b);
      }
      return visible;
    }
    const end = walk(blocks, []);
    return found ?? end;
  }
  function ensureOutput(blocks, b) {
    if (!b.out) {
      const used = new Set();
      for (const { block } of Policy.entries(blocks)) {
        used.add(block.out);
        for (const ref of Control.refs(block))
          if (ref.kind === 'out') used.add(ref.name);
      }
      let i = 1;
      while (used.has(Policy.types[b.kind].name + ' ' + i)) i++;
      b.out = Policy.types[b.kind].name + ' ' + i;
    }
    return b.out;
  }
  function refLabel(ref) {
    return ref.kind === 'var'
      ? ref.name
      : ref.name + ' · ' + (ports[ref.port]?.name ?? ref.port);
  }
  function issues(blocks, vars) {
    const problems = [],
      all = Policy.entries(blocks),
      written = new Set();
    for (const e of all) {
      const b = e.block;
      if (b.test || b.calc) {
        try {
          Control.validate(b, vars, eligible(blocks, b.id));
        } catch (error) {
          problems.push({
            id: b.id,
            label: Policy.types[b.kind].name + ' · ' + error.message,
          });
        }
      }
      if (b.branches) {
        const usage = Policy.lanes.map((lane) => {
          const nodes = Policy.entries(b.branches[lane]).map((e) => e.block);
          return {
            writes: new Set(nodes.map((n) => n.calc?.store).filter(Boolean)),
            reads: new Set(
              nodes
                .flatMap(Control.refs)
                .filter((r) => r.kind === 'var')
                .map((r) => r.name),
            ),
          };
        });
        for (const [i, u] of usage.entries()) {
          const other = usage[1 - i];
          for (const name of u.writes)
            if (other.reads.has(name) || other.writes.has(name)) {
              problems.push({
                id: b.id,
                label: '병렬 분기가 동시에 읽거나 쓰는 변수 · ' + name,
              });
            }
        }
      }
      if (b.out && written.has(b.out))
        problems.push({ id: b.id, label: '출력 이름이 중복됩니다 · ' + b.out });
      if (b.out) written.add(b.out);
      for (const [slot, ref] of Object.entries(b.bindings ?? {})) {
        const type = inputTypes[slot];
        let error = '';
        if (ref.kind === 'var') {
          const v = vars.find((v) => v.name === ref.name);
          if (!v) error = '변수를 찾을 수 없습니다';
          else if (v.type !== type) error = '자료형이 맞지 않습니다';
          else if (slot !== 'pose' && !Policy.check(slot, v.value))
            error = '변수 값이 입력 허용 범위를 벗어납니다';
        } else {
          const src = eligible(blocks, b.id).find((n) => n.out === ref.name);
          if (!src) error = '이 위치에서 사용할 수 없는 출력입니다';
          else if (
            !outputsFor(src).includes(ref.port) ||
            ports[ref.port].type !== type
          )
            error = '출력 자료형이 맞지 않습니다';
        }
        if (error)
          problems.push({
            id: b.id,
            label:
              Policy.types[b.kind].name + ' · ' + refLabel(ref) + ' · ' + error,
          });
      }
      if (b.args.target === 'input' && !b.bindings?.pose)
        problems.push({
          id: b.id,
          label: '목표 위치로 이동 · 자세 입력을 연결하세요.',
        });
    }
    return problems;
  }
  function refCode(ref) {
    return ref.kind === 'var'
      ? 'variables[' + JSON.stringify(ref.name) + ']["value"]'
      : 'outputs[' +
          JSON.stringify(ref.name) +
          '][' +
          JSON.stringify(ref.port) +
          ']';
  }
  function parseRef(text) {
    const m = /^(variables|outputs)\["([^"]+)"\]\["(\w+)"\]$/.exec(text);
    if (!m || !safeName(m[2])) return null;
    if (m[1] === 'variables')
      return m[3] === 'value' ? { kind: 'var', name: m[2] } : null;
    return Object.hasOwn(ports, m[3])
      ? { kind: 'out', name: m[2], port: m[3] }
      : null;
  }
  function argumentsList(text, fail) {
    if (!text.trim()) return [];
    const items = [];
    let start = 0,
      depth = 0,
      quote = '';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === quote) quote = '';
        continue;
      }
      if (c === '"' || c === "'") {
        quote = c;
        continue;
      }
      if ('([{'.includes(c)) depth++;
      if (')]}'.includes(c)) depth--;
      if (depth < 0) fail('괄호를 확인하세요.');
      if (c === ',' && !depth) {
        items.push(text.slice(start, i).trim());
        start = i + 1;
      }
    }
    if (depth || quote) fail('인수의 괄호와 따옴표를 확인하세요.');
    items.push(text.slice(start).trim());
    return items;
  }
  return {
    types,
    frames,
    inputTypes,
    ports,
    outputs,
    outputsFor,
    defaults,
    validVariable,
    safeName,
    eligible,
    ensureOutput,
    refLabel,
    issues,
    refCode,
    parseRef,
    argumentsList,
  };
})();
