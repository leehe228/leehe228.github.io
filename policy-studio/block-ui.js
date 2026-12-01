'use strict';
const BlockUI = (() => {
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  const outName = (b, k) =>
    b.kind === 'read_state' && k === 'tcp_pose'
      ? 'TCP 현재 자세'
      : Ports.ports[k].name;
  const sectionName = {
    yes: '참일 때',
    no: '거짓일 때',
    body: '반복 본문',
    attempt: '감시할 작업',
    handlers: '오류 처리',
    recover: '복구 작업',
  };
  function inputs(b) {
    if (b.kind === 'try') return [['실행', '감시할 작업을 순서대로 실행']];
    if (b.kind === 'except')
      return [['대상', '앞선 catch가 처리하지 않은 오류']];
    if (b.branches) return [['실행 분기', '오른팔 · 왼팔']];
    if (b.test && (b.kind === 'condition' || b.mode === 'until')) {
      return b.test.terms.map((t, i) => [
        (i === 0 ? '조건' : b.test.join === 'and' ? '그리고' : '또는') +
          ' ' +
          (i + 1),
        Control.termText(t, Control.describe),
      ]);
    }
    if (b.kind === 'repeat') return [['반복 횟수', Control.describe(b.count)]];
    if (b.calc) {
      const c = b.calc;
      return c.mode === 'pose'
        ? [
            ['기준 자세', Control.describe(c.left)],
            ['이동 축', c.axis.toUpperCase()],
            [
              '변위',
              Control.describe(c.right) +
                (typeof c.right === 'number' ? ' mm' : ''),
            ],
          ]
        : [
            ['왼쪽 값', Control.describe(c.left)],
            ['연산자', c.op],
            ['오른쪽 값', Control.describe(c.right)],
          ];
    }
    const rows = [];
    for (const [k, v] of Object.entries(b.args)) {
      const f = Policy.fields[k],
        ref = b.bindings?.[k];
      if (Policy.axes.includes(k)) continue;
      if (k === 'target' && b.bindings?.pose) {
        rows.push(['목표 자세', Ports.refLabel(b.bindings.pose)]);
        continue;
      }
      let value = ref
        ? Ports.refLabel(ref)
        : (f.choices?.[v] ??
          (f.builtin
            ? v !== f.builtin
              ? '업로드 이미지'
              : k === 'image'
                ? '카메라 프레임'
                : Policy.label('part', b.args.part)
            : v + ' ' + f.unit));
      if (k === 'target' && v === 'pose')
        value = Policy.axes.map((k) => b.args[k]).join(', ') + ' (mm / °)';
      rows.push([f.label, value]);
    }
    return rows;
  }
  function sockets(b, span, decision, formatValue, error) {
    const wrap = el('span', 'sockets');
    function bank(cls, title, rows) {
      const bank = el('span', 'port-bank ' + cls);
      bank.append(el('span', 'bank-label', title));
      for (const [name, value, type] of rows) {
        const row = el('span', 'socket-row');
        const label = el('span', 'socket-name', name);
        if (type) label.append(el('em', 'socket-type', type));
        row.append(label, el('span', 'socket-value', value));
        bank.append(row);
      }
      wrap.append(bank);
    }
    bank('input-bank', '입력', inputs(b));
    const rows = Ports.outputsFor(b).map((k) => {
      const type = Ports.ports[k].type;
      const value = error
        ? error.runtime
          ? '오류 · ' + error.type
          : '입력 확인'
        : span
          ? formatValue(type, span.output[k])
          : '미실행';
      return [outName(b, k), value, Ports.types[type].label];
    });
    if (b.kind === 'try' || Control.isHandler(b.kind))
      rows.push(['처리 경로', decision?.route ?? '미실행']);
    if (b.branches) rows.push(['합류', '두 팔의 작업 완료']);
    if (b.calc?.store) rows.push(['저장 변수', b.calc.store]);
    if (b.kind === 'condition')
      rows.push([
        '실행 분기',
        error
          ? '조건 확인'
          : decision
            ? [
                decision.yes ? '참 × ' + decision.yes : '',
                decision.no ? '거짓 × ' + decision.no : '',
              ]
                .filter(Boolean)
                .join(' / ')
            : '미실행',
      ]);
    if (b.kind === 'repeat')
      rows.push([
        '본문 실행',
        error ? '조건 확인' : decision ? decision.count + '회' : '미실행',
      ]);
    bank(
      'output-bank',
      b.sections || b.branches ? '흐름 출력' : '출력 · 미리보기',
      rows,
    );
    return wrap;
  }
  function controls(host, b, blocks, variables, changed) {
    const form = el('section', 'flow-controls');
    host.after(form);
    const select = (label, options, value, onchange) => {
      const row = el('label', 'flow-field', label),
        input = el('select');
      for (const [key, text] of options)
        input.add(new Option(text, String(key)));
      input.value = String(value);
      input.onchange = () => {
        onchange(input.value);
        changed();
      };
      row.append(input);
      return row;
    };
    function numeric(label, value, onchange) {
      const input = el('input');
      input.type = 'number';
      input.step = 'any';
      input.required = true;
      input.setAttribute('aria-label', label);
      input.value = value;
      input.onchange = () => {
        if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) {
          input.reportValidity();
          return;
        }
        onchange(input.valueAsNumber);
        changed();
      };
      return input;
    }
    function operand(label, v, accept, set) {
      const row = el('div', 'flow-operand');
      const sources = [];
      const pose = accept === 'pose6d';
      function add(label, ref, type, producer) {
        function option(text, r, t) {
          if (
            accept === t ||
            (accept === 'scalar' && !['pose6d', 'joints'].includes(t))
          )
            sources.push({ label: text, ref: r, producer });
        }
        option(label, ref, type);
        if (type === 'pose6d')
          for (const axis of Policy.axes)
            option(
              label + ' · ' + axis.toUpperCase(),
              { ...ref, field: axis },
              Control.axes.includes(axis) ? 'length' : 'angle',
            );
        if (type === 'joints')
          for (let i = 0; i < 7; i++)
            option(label + ' · J' + (i + 1), { ...ref, field: i }, 'angle');
      }
      for (const variable of variables)
        add(
          '변수 · ' + variable.name,
          { kind: 'var', name: variable.name },
          variable.type,
        );
      for (const src of Ports.eligible(blocks, b.id))
        for (const port of Ports.outputsFor(src))
          add(
            (src.out ?? Policy.types[src.kind].name + ' #' + src.id.slice(1)) +
              ' → ' +
              outName(src, port),
            { kind: 'out', name: src.out, port },
            Ports.ports[port].type,
            src,
          );
      const options = [
        ['literal', pose ? '직접 입력 · 6D' : '직접 입력'],
        ...sources.map((item, i) => [i, item.label]),
      ];
      let index = 'literal';
      if (v?.kind) {
        index = sources.findIndex(
          ({ ref }) =>
            ref.kind === v.kind &&
            ref.name === v.name &&
            ref.port === v.port &&
            ref.field === v.field,
        );
        if (index < 0) options.push([-1, '연결 확인 · ' + Control.describe(v)]);
      }
      row.append(
        select(label, options, index, (key) => {
          if (key === 'literal') set(pose ? Ports.defaults('pose6d') : 0);
          else if (sources[key]) {
            const { ref, producer } = sources[key];
            if (producer) ref.name = Ports.ensureOutput(blocks, producer);
            set(ref);
          }
        }),
      );
      if (!v?.kind) {
        if (pose) {
          row.append(
            select('좌표계', Object.entries(Ports.frames), v.frame, (key) =>
              set({ ...v, frame: key }),
            ),
          );
          const grid = el('div', 'flow-pose');
          for (const axis of Policy.axes) {
            const label = el(
              'label',
              'flow-field',
              axis.toUpperCase() + ' · ' + Policy.fields[axis].unit,
            );
            const input = numeric(axis, v[axis], (n) =>
              set({ ...v, [axis]: n }),
            );
            input.min = Policy.fields[axis].min;
            input.max = Policy.fields[axis].max;
            input.step = Policy.fields[axis].step;
            label.append(input);
            grid.append(label);
          }
          row.append(grid);
        } else row.append(numeric(label + ' 직접 입력', v, set));
      }
      return row;
    }
    if (b.kind === 'repeat') {
      form.append(
        select(
          '반복 방식',
          [
            ['count', 'N회 반복'],
            ['until', '조건을 만족할 때까지'],
          ],
          b.mode,
          (v) => (b.mode = v),
        ),
      );
      if (b.mode === 'count')
        form.append(
          operand('반복 횟수', b.count, 'number', (v) => (b.count = v)),
        );
    }
    if (b.kind === 'condition' || (b.kind === 'repeat' && b.mode === 'until')) {
      form.append(
        select(
          b.kind === 'repeat' ? '종료 조건' : '분기 조건',
          [
            ['and', '모두 만족 (AND)'],
            ['or', '하나 이상 만족 (OR)'],
          ],
          b.test.join,
          (v) => (b.test.join = v),
        ),
      );
      b.test.terms.forEach((t, i) => {
        const group = el('fieldset', 'compare-term');
        group.append(el('legend', null, '비교 ' + (i + 1)));
        group.append(
          operand('왼쪽 값', t.left, 'scalar', (v) => (t.left = v)),
          select(
            '비교 연산자',
            Control.operators.map((v) => [v, v]),
            t.op,
            (v) => (t.op = v),
          ),
          operand('오른쪽 값', t.right, 'scalar', (v) => (t.right = v)),
        );
        if (b.test.terms.length > 1) {
          const remove = el('button', 'term-remove', '비교 삭제');
          remove.onclick = () => {
            b.test.terms.splice(i, 1);
            changed();
          };
          group.append(remove);
        }
        form.append(group);
      });
      const add = el('button', 'lane-add', '+ 비교 추가');
      add.onclick = () => {
        b.test.terms.push(Control.term());
        changed();
      };
      form.append(add);
    }
    if (b.calc) {
      const c = b.calc,
        pose = c.mode === 'pose';
      form.append(
        select(
          '연산 종류',
          [
            ['number', '수치 연산'],
            ['pose', '6D 자세 이동'],
          ],
          c.mode,
          (mode) => {
            const variable = variables.find(
              (v) => v.type === mode.replace('pose', 'pose6d'),
            );
            const left = variable
              ? { kind: 'var', name: variable.name }
              : mode === 'pose'
                ? Ports.defaults('pose6d')
                : 0;
            Object.assign(c, {
              mode,
              left,
              right: mode === 'pose' ? 30 : 1,
              store: '',
              op: '+',
            });
          },
        ),
      );
      form.append(
        operand(
          pose ? '기준 자세' : '왼쪽 값',
          c.left,
          pose ? 'pose6d' : 'number',
          (v) => (c.left = v),
        ),
        pose
          ? select(
              '이동 축',
              Control.axes.map((v) => [v, v.toUpperCase()]),
              c.axis,
              (v) => (c.axis = v),
            )
          : select(
              '연산자',
              Control.arithmetic.map((v) => [v, v]),
              c.op,
              (v) => (c.op = v),
            ),
        operand(
          pose ? '변위 (mm)' : '오른쪽 값',
          c.right,
          pose ? 'length' : 'number',
          (v) => (c.right = v),
        ),
      );
      const stores = variables
        .filter((v) => v.type === (pose ? 'pose6d' : 'number'))
        .map((v) => [v.name, v.name]);
      if (c.store && !stores.some(([key]) => key === c.store))
        stores.push([c.store, '연결 확인 · ' + c.store]);
      form.append(
        select(
          '결과 저장',
          [['', '출력 포트만 사용'], ...stores],
          c.store,
          (v) => (c.store = v),
        ),
      );
    }
  }
  return { sockets, controls, outName, sectionName };
})();
