'use strict';
const Control = (() => {
  const operators = ['>', '<', '!=', '==', '<=', '>='];
  const arithmetic = ['+', '-', '*', '/'];
  const axes = ['x', 'y', 'z'];
  const term = () => ({ left: 0, op: '==', right: 0 });
  const test = () => ({ join: 'and', terms: [term()] });
  const calc = () => ({
    mode: 'number',
    left: 0,
    op: '+',
    right: 1,
    axis: 'y',
    store: '',
  });
  function initial(kind) {
    if (kind === 'try') return { sections: { attempt: [], handlers: [] } };
    if (isHandler(kind)) return { sections: { recover: [] } };
    if (kind === 'condition')
      return { sections: { yes: [], no: [] }, test: test() };
    if (kind === 'repeat')
      return { sections: { body: [] }, mode: 'count', count: 3, test: test() };
    return kind === 'calculate' ? { calc: calc() } : {};
  }
  function isHandler(kind) {
    return kind === 'catch' || kind === 'except';
  }
  class ExecutionError extends Error {
    constructor(type, message) {
      super(message);
      this.name = type;
    }
  }
  function operands(b) {
    if (b.calc) return [b.calc.left, b.calc.right];
    if (b.kind === 'repeat' && b.mode === 'count') return [b.count];
    return b.test?.terms.flatMap((t) => [t.left, t.right]) ?? [];
  }
  function refs(b) {
    return [...Object.values(b.bindings ?? {}), ...operands(b)].filter(
      (v) => v?.kind,
    );
  }
  function operandCode(v) {
    if (!v?.kind) return JSON.stringify(v);
    return (
      Ports.refCode(v) +
      (v.field == null ? '' : '[' + JSON.stringify(v.field) + ']')
    );
  }
  function parseOperand(raw, fail) {
    const s = raw.trim();
    const ref = Ports.parseRef(s);
    if (ref) return ref;
    const member = /^(.*)\[("[xyz]"|"r[xyz]"|[0-6])\]$/.exec(s);
    if (member && Ports.parseRef(member[1]))
      return { ...Ports.parseRef(member[1]), field: JSON.parse(member[2]) };
    try {
      const v = JSON.parse(s);
      if (
        (typeof v === 'number' && Number.isFinite(v)) ||
        Ports.validVariable({ name: 'pose', type: 'pose6d', value: v })
      )
        return v;
    } catch {}
    fail('피연산자에는 수치, 자세 또는 변수·출력 참조가 필요합니다.');
  }
  function describe(v) {
    if (v?.kind)
      return (
        Ports.refLabel(v) +
        (v.field == null
          ? ''
          : ' · ' +
            (typeof v.field === 'number'
              ? 'J' + (v.field + 1)
              : v.field.toUpperCase()))
      );
    return typeof v === 'object' ? '직접 입력 자세' : String(v);
  }
  const termText = (t, fmt) => fmt(t.left) + ' ' + t.op + ' ' + fmt(t.right);
  const testCode = (t) =>
    t.terms
      .map((row) => '(' + termText(row, operandCode) + ')')
      .join(' ' + t.join + ' ');
  function parseTest(raw, fail) {
    // Quotes protect variable names such as "left and right".
    const tokens = raw.match(/"[^"]*"|\s+(?:and|or)\s+|[^"\s]+|\s+/g) ?? [];
    const pieces = [''];
    let join;
    for (const token of tokens) {
      const junction = /^\s+(and|or)\s+$/.exec(token);
      if (!junction) {
        pieces[pieces.length - 1] += token;
        continue;
      }
      if (join && join !== junction[1])
        fail('한 블록에는 AND 또는 OR 한 가지를 사용하세요.');
      join = junction[1];
      pieces.push('');
    }
    const terms = pieces.map((piece) => {
      let expr = piece.trim();
      if (expr.startsWith('(') && expr.endsWith(')')) expr = expr.slice(1, -1);
      const m = /^(.+?)\s*(>=|<=|!=|==|>|<)\s*(.+)$/.exec(expr);
      if (!m) fail('비교식을 확인하세요.');
      return {
        left: parseOperand(m[1], fail),
        op: m[2],
        right: parseOperand(m[3], fail),
      };
    });
    return { join: join ?? 'and', terms };
  }
  function calcCode(b) {
    const c = b.calc,
      port = Ports.outputsFor(b)[0];
    const expr =
      c.mode === 'pose'
        ? 'translate(' +
          [
            operandCode(c.left),
            JSON.stringify(c.axis),
            operandCode(c.right),
          ].join(', ') +
          ')'
        : operandCode(c.left) + ' ' + c.op + ' ' + operandCode(c.right);
    const target = b.out ? 'outputs[' + JSON.stringify(b.out) + ']' : 'result';
    const lines = [target + ' = {"' + port + '": ' + expr + '}'];
    if (c.store)
      lines.push(
        Ports.refCode({ kind: 'var', name: c.store }) +
          ' = ' +
          target +
          '["' +
          port +
          '"]',
      );
    return lines;
  }
  function parseCalc(line, next, fail, block) {
    const m =
      /^(result|outputs\["([^"]+)"\]) = \{"(number_result|pose_result)": (.*)\}$/.exec(
        line,
      );
    if (!m) return null;
    const b = block('calculate'),
      c = b.calc;
    if (m[2]) {
      if (!Ports.safeName(m[2])) fail('출력 이름을 확인하세요.');
      b.out = m[2];
    }
    if (m[3] === 'pose_result') {
      const call = /^translate\((.*)\)$/.exec(m[4]);
      const args = call && Ports.argumentsList(call[1], fail);
      if (args?.length !== 3 || !/^"[xyz]"$/.test(args[1]))
        fail('이동 축과 거리를 확인하세요.');
      Object.assign(c, {
        mode: 'pose',
        left: parseOperand(args[0], fail),
        axis: JSON.parse(args[1]),
        right: parseOperand(args[2], fail),
      });
    } else {
      let expr;
      // Operators in quoted variable names are part of the reference.
      let quoted = false;
      for (let i = 0; i < m[4].length - 2; i++) {
        if (m[4][i] === '"') quoted = !quoted;
        if (
          !quoted &&
          m[4][i] === ' ' &&
          arithmetic.includes(m[4][i + 1]) &&
          m[4][i + 2] === ' '
        ) {
          expr = [m[4].slice(0, i), m[4][i + 1], m[4].slice(i + 3)];
          break;
        }
      }
      if (!expr) fail('수치 연산식을 확인하세요.');
      Object.assign(c, {
        left: parseOperand(expr[0], fail),
        op: expr[1],
        right: parseOperand(expr[2], fail),
      });
    }
    const store = /^variables\["([^"]+)"\]\["value"\] = (.+)$/.exec(next ?? '');
    if (store && store[2] === m[1] + '["' + m[3] + '"]') {
      if (!Ports.safeName(store[1])) fail('저장할 변수 이름을 확인하세요.');
      c.store = store[1];
    }
    return b;
  }
  function sourceType(v, vars, sources) {
    if (typeof v === 'number') return 'literal';
    if (!v?.kind) return 'pose6d';
    const producer = sources.find((b) => b.out === v.name);
    const type =
      v.kind === 'var'
        ? vars.find((x) => x.name === v.name)?.type
        : producer &&
          Ports.outputsFor(producer).includes(v.port) &&
          Ports.ports[v.port].type;
    if (!type) throw Error('사용할 수 없는 변수 또는 출력 · ' + describe(v));
    if (v.field == null) return type;
    if (type === 'pose6d' && Policy.axes.includes(v.field))
      return axes.includes(v.field) ? 'length' : 'angle';
    if (
      type === 'joints' &&
      Number.isInteger(v.field) &&
      v.field >= 0 &&
      v.field < 7
    )
      return 'angle';
    throw Error('자세 축 또는 관절 번호를 확인하세요.');
  }
  function validate(b, vars, sources) {
    const type = (v) => sourceType(v, vars, sources);
    const accepts = (v, t) =>
      type(v) === t || (type(v) === 'literal' && t !== 'pose6d');
    if (b.kind === 'repeat' && b.mode === 'count') {
      if (
        !accepts(b.count, 'number') ||
        (typeof b.count === 'number' &&
          (!Number.isInteger(b.count) || b.count < 0))
      )
        throw Error('반복 횟수에는 0 이상의 정수가 필요합니다.');
    } else if (b.test) {
      for (const t of b.test.terms) {
        const a = type(t.left),
          c = type(t.right);
        if (
          [a, c].some((x) => ['pose6d', 'joints'].includes(x)) ||
          (a !== c && a !== 'literal' && c !== 'literal')
        )
          throw Error('같은 단위의 수치를 비교하세요.');
      }
    } else if (b.calc) {
      const c = b.calc,
        pose = c.mode === 'pose';
      if (
        !accepts(c.left, pose ? 'pose6d' : 'number') ||
        !accepts(c.right, pose ? 'length' : 'number')
      )
        throw Error('연산 입력의 자료형을 확인하세요.');
      if (
        c.store &&
        vars.find((v) => v.name === c.store)?.type !==
          (pose ? 'pose6d' : 'number')
      )
        throw Error('결과를 저장할 변수의 자료형을 확인하세요.');
    }
  }
  function read(v, s) {
    if (!v?.kind) return v;
    const value =
      v.kind === 'var' ? s.locals[v.name] : s.values[v.name]?.[v.port];
    const result = v.field == null ? value : value?.[v.field];
    if (result == null)
      throw Error('입력값을 읽을 수 없습니다 · ' + describe(v));
    return result;
  }
  function condition(t, s) {
    const match = (row) => {
      const a = read(row.left, s),
        b = read(row.right, s);
      return {
        '>': a > b,
        '<': a < b,
        '!=': a !== b,
        '==': a === b,
        '<=': a <= b,
        '>=': a >= b,
      }[row.op];
    };
    return t.join === 'and' ? t.terms.every(match) : t.terms.some(match);
  }
  function calculate(c, s) {
    const a = read(c.left, s),
      b = read(c.right, s);
    if (c.mode === 'pose') {
      const sum = a[c.axis] + b;
      if (!Number.isFinite(sum))
        throw new ExecutionError('ValueError', '좌표를 계산할 수 없습니다.');
      return { ...a, [c.axis]: sum };
    }
    if (c.op === '/' && b === 0)
      throw new ExecutionError(
        'ZeroDivisionError',
        '0 나눗셈은 계산할 수 없습니다.',
      );
    const n = {
      '+': () => a + b,
      '-': () => a - b,
      '*': () => a * b,
      '/': () => a / b,
    }[c.op]();
    if (!Number.isFinite(n))
      throw new ExecutionError(
        'ValueError',
        '연산 결과를 계산할 수 없습니다. 입력값과 0 나눗셈을 확인하세요.',
      );
    return n;
  }
  function example(block) {
    const counter = { kind: 'var', name: '현재 횟수' },
      limit = { kind: 'var', name: '목표 횟수' };
    const read = block('read_state');
    read.out = '오른팔 상태';
    const shift = block('calculate');
    shift.out = '이동 목표';
    Object.assign(shift.calc, {
      mode: 'pose',
      left: { kind: 'out', name: read.out, port: 'tcp_pose' },
      right: 30,
    });
    const branch = block('condition');
    branch.test.terms = [
      { left: counter, op: '<', right: limit },
      {
        left: { kind: 'out', name: read.out, port: 'tcp_pose', field: 'z' },
        op: '>',
        right: 0,
      },
    ];
    const move = block('move_to', { target: 'input', offset_z: 0 });
    move.bindings = {
      pose: { kind: 'out', name: shift.out, port: 'pose_result' },
    };
    branch.sections.yes.push(move);
    branch.sections.no.push(block('wait', { seconds: 0.5 }));
    const loop = block('repeat');
    loop.mode = 'until';
    loop.test.terms = [{ left: counter, op: '>=', right: limit }];
    const increment = block('calculate');
    Object.assign(increment.calc, { left: counter, store: counter.name });
    loop.sections.body.push(increment, block('wait', { seconds: 0.2 }));
    return {
      blocks: [read, shift, branch, loop],
      variables: [
        { name: counter.name, type: 'number', value: 0 },
        { name: limit.name, type: 'number', value: 3 },
      ],
    };
  }
  return {
    ExecutionError,
    isHandler,
    operators,
    arithmetic,
    axes,
    term,
    initial,
    refs,
    describe,
    termText,
    testCode,
    parseTest,
    operandCode,
    parseOperand,
    calcCode,
    parseCalc,
    validate,
    read,
    condition,
    calculate,
    example,
  };
})();
