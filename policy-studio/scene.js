'use strict';
const Workcell = (() => {
  const pi = Math.PI,
    clamp = (v, a, b) => Math.max(a, Math.min(b, v)),
    lerp = (a, b, t) => a + (b - a) * t;
  const armNames = ['left', 'right'],
    parts = ['small_ring', 'large_ring'];
  const mounts = { left: [-0.47, 0.255, 0.105], right: [-0.47, -0.255, 0.105] };
  const shelf = {
    small_ring: [0.145, -0.205, 0.133],
    large_ring: [0.145, 0.205, 0.133],
  };
  const jig = {
    small_ring: [0.28, -0.068, 0.112],
    large_ring: [0.28, 0.068, 0.112],
  };
  const joints = [
    [0, 0, 0.333, 0],
    [0, 0, 0, -pi / 2],
    [0, -0.316, 0, pi / 2],
    [0.0825, 0, 0, pi / 2],
    [-0.0825, 0.384, 0, -pi / 2],
    [0, 0, 0, pi / 2],
    [0.088, 0, 0, pi / 2],
  ];
  const rest = {
    left: [0.17, -0.47, -0.13, -2.05, 0.12, 1.67, 0.83],
    right: [-0.16, 0.2, 0.11, -2.15, -0.08, 2.37, 0.76],
  };
  const limits = [
    [-2.75, 2.75],
    [-1.74, 1.74],
    [-2.75, 2.75],
    [-3.0, -0.16],
    [-2.75, 2.75],
    [0.12, 3.72],
    [-2.8, 2.8],
  ];
  const clone = (o) => JSON.parse(JSON.stringify(o));
  let robot = {},
    rings = {},
    renderer,
    scene,
    camera,
    cameraViews,
    canvas,
    target,
    orbit,
    markers = {},
    needsDraw = true;
  function transform(arm, q) {
    const m = new THREE.Matrix4().makeTranslation(...mounts[arm]),
      tmp = new THREE.Matrix4();
    joints.forEach(([x, y, z, roll], i) =>
      m
        .multiply(tmp.makeTranslation(x, y, z))
        .multiply(tmp.makeRotationX(roll))
        .multiply(tmp.makeRotationZ(q[i])),
    );
    m.multiply(tmp.makeTranslation(0, 0, 0.219));
    return m;
  }
  const xyz = (m) => m.elements.slice(12, 15);
  const fk = (arm, q) => xyz(transform(arm, q));
  const quaternion = (m) => new THREE.Quaternion().setFromRotationMatrix(m);
  const rad = Math.PI / 180;
  // Fixed-base roll, pitch, yaw: Rz(rz) Ry(ry) Rx(rx). TCP is the fingertip midpoint.
  function fromBase(arm, a) {
    const m = new THREE.Matrix4().makeRotationFromEuler(
      new THREE.Euler(a.rx * rad, a.ry * rad, a.rz * rad, 'ZYX'),
    );
    m.setPosition(
      ...mounts[arm].map((origin, i) => origin + a[['x', 'y', 'z'][i]] / 1000),
    );
    return m;
  }
  function toBase(arm, m) {
    const e = new THREE.Euler().setFromRotationMatrix(m, 'ZYX');
    const vals = [
      ...xyz(m).map((v, i) => (v - mounts[arm][i]) * 1000),
      e.x / rad,
      e.y / rad,
      e.z / rad,
    ];
    return Object.fromEntries(
      Policy.axes.map((name, i) => [name, Math.round(vals[i] * 10) / 10 || 0]),
    );
  }
  function goalFor(state, a) {
    if (a.target === 'pose') return fromBase(a.arm, a);
    if (a.target === 'home') return transform(a.arm, rest[a.arm]);
    const p =
      a.target === 'shelf'
        ? state.parts[state.part]
        : jig[state.hold[a.arm] || state.part];
    return new THREE.Matrix4()
      .makeRotationX(pi)
      .setPosition(p[0], p[1], p[2] + a.height / 1000);
  }
  function angularDelta(current, desired) {
    const q = quaternion(desired)
      .multiply(quaternion(current).invert())
      .normalize();
    const mag = Math.hypot(q.x, q.y, q.z);
    const factor =
      mag < 1e-10
        ? 2
        : (2 * Math.atan2(mag, Math.abs(q.w)) * (q.w < 0 ? -1 : 1)) / mag;
    return [q.x * factor, q.y * factor, q.z * factor];
  }
  function difference(current, desired) {
    return [
      ...xyz(desired).map((v, i) => v - current.elements[12 + i]),
      ...angularDelta(current, desired).map((v) => v * 0.16),
    ];
  }
  function solve(arm, seed, goal) {
    const q = seed.slice();
    for (let it = 0; it < 110; it++) {
      const pose = transform(arm, q),
        err = difference(pose, goal);
      if (Math.hypot(...err) < 0.0008) break;
      const jac = q.map((_, k) => {
        const qq = q.slice();
        qq[k] += 0.0003;
        return difference(pose, transform(arm, qq)).map((v) => v / 0.0003);
      });
      const n = 6,
        mat = Array.from({ length: n }, (_, i) =>
          Array.from({ length: n + 1 }, (_, j) =>
            j === n
              ? err[i]
              : jac.reduce(
                  (s, col) => s + col[i] * col[j],
                  i === j ? 0.0003 : 0,
                ),
          ),
        );
      for (let i = 0; i < n; i++) {
        const d = mat[i][i];
        for (let j = i; j <= n; j++) mat[i][j] /= d;
        for (let k = 0; k < n; k++) {
          if (k === i) continue;
          const a = mat[k][i];
          for (let j = i; j <= n; j++) mat[k][j] -= a * mat[i][j];
        }
      }
      const dq = jac.map((col) =>
          col.reduce((s, v, i) => s + v * mat[i][n], 0),
        ),
        f = Math.min(1, 0.18 / Math.max(0.000001, ...dq.map(Math.abs)));
      q.forEach((v, i) => (q[i] = clamp(v + dq[i] * f, ...limits[i])));
    }
    return q;
  }
  function startState() {
    return {
      q: clone(rest),
      jaw: { left: 0.058, right: 0.058 },
      parts: clone(shelf),
      hold: { left: null, right: null },
      targets: { left: 'home', right: 'home' },
      part: 'small_ring',
      selectedParts: { right: 'small_ring', left: 'small_ring' },
      values: {},
    };
  }
  function linear(blocks, initial, start, lane) {
    const s = clone(initial);
    let time = start;
    const spans = [];
    for (const b of blocks) {
      const a = { ...b.args };
      let linkedPose = null;
      for (const [slot, ref] of Object.entries(b.bindings ?? {})) {
        const value =
          ref.kind === 'var'
            ? s.locals[ref.name]
            : s.values[ref.name]?.[ref.port];
        if (value === undefined) continue;
        if (slot === 'pose') {
          if (
            typeof value === 'object' &&
            Object.hasOwn(Ports.frames, value.frame)
          )
            linkedPose = value;
        } else if (Policy.check(slot, value)) a[slot] = value;
        else
          throw new Control.ExecutionError(
            'ValueError',
            Policy.fields[slot].label + ' 입력값의 허용 범위를 확인하세요.',
          );
      }
      const arm = a.arm || lane || 'right',
        from = clone(s);
      let dt = 0.65,
        via = null,
        viaAt = 0.5;
      const tip = () => fk(arm, s.q[arm]).slice(0, 3);
      const move = (dest) => {
        const tcp = transform(arm, s.q[arm]).setPosition(...dest);
        s.q[arm] = solve(arm, s.q[arm], tcp);
      };
      let requestedPose = null;
      if (b.kind === 'locate') {
        for (const side of lane ? [lane] : armNames)
          s.selectedParts[side] = a.part;
      }
      s.part = s.selectedParts[arm];
      if (b.kind === 'move_to') {
        if (a.target === 'input') {
          const pose = linkedPose ?? {
            frame: a.arm + '_base',
            ...toBase(a.arm, transform(a.arm, s.q[a.arm])),
          };
          const sourceArm =
            pose.frame === 'world' ? null : pose.frame.replace('_base', '');
          for (const axis of Policy.axes) a[axis] = pose[axis];
          for (const [i, k] of ['x', 'y', 'z'].entries()) {
            a[k] +=
              ((sourceArm ? mounts[sourceArm][i] : 0) - mounts[a.arm][i]) *
              1000;
          }
          a.z += a.offset_z;
          a.target = 'pose';
        }
        const goal = goalFor(s, a),
          dest = xyz(goal);
        requestedPose = toBase(arm, goal);
        s.targets[arm] = a.target;
        const start = tip();
        if (s.hold[arm] && (a.target === 'jig' || a.target === 'pose')) {
          const lift = transform(arm, s.q[arm]).setPosition(
            start[0],
            start[1],
            Math.max(start[2] + 0.05, dest[2]),
          );
          via = solve(arm, s.q[arm], lift);
          s.q[arm] = via.slice();
        }
        s.q[arm] =
          a.target === 'home' ? rest[arm].slice() : solve(arm, s.q[arm], goal);
        const reached = transform(arm, s.q[arm]);
        if (
          Math.hypot(...dest.map((v, i) => v - reached.elements[12 + i])) >
            0.005 ||
          Math.hypot(...angularDelta(reached, goal)) > 2 * rad
        )
          throw new Control.ExecutionError(
            'RuntimeError',
            '모델에서 목표 자세에 도달하지 못했습니다.',
          );
        const distance = (p, q) =>
          Math.hypot(...p.slice(0, 3).map((v, i) => v - q[i]));
        const intermediate = via ? fk(arm, via) : start,
          first = distance(start, intermediate),
          second = distance(intermediate, tip());
        viaAt = clamp(first / (first + second || 1), 0.05, 0.95);
        dt = Math.max(
          0.4,
          (first + second) / (a.speed / 1000),
          Math.hypot(...angularDelta(transform(arm, from.q[arm]), reached)) /
            (pi / 2),
        );
      }
      if (b.kind === 'home') {
        s.targets[arm] = 'home';
        s.q[arm] = rest[arm].slice();
        dt = clamp(
          Math.hypot(...tip().map((v, i) => v - fk(arm, from.q[arm])[i])) /
            (a.speed / 1000),
          0.4,
          16,
        );
      }
      if (b.kind === 'grasp') {
        if (
          (s.targets[arm] === 'shelf' ||
            (s.targets[arm] === 'pose' &&
              Math.hypot(
                tip()[0] - s.parts[s.part][0],
                tip()[1] - s.parts[s.part][1],
              ) < 0.009 &&
              Math.abs(tip()[2] - s.parts[s.part][2]) < 0.13)) &&
          !s.hold[arm] &&
          !Object.values(s.hold).includes(s.part)
        ) {
          move(s.parts[s.part]);
          s.hold[arm] = s.part;
        }
        s.jaw[arm] = a.width / 1000;
        dt = Math.max(
          0.05,
          (Math.abs(s.jaw[arm] - from.jaw[arm]) * 1000) / a.closing_speed,
        );
      }
      if (b.kind === 'insert') {
        const pos =
          s.targets[arm] === 'jig' ? jig[s.hold[arm] || s.part] : tip();
        move([pos[0], pos[1], Math.max(0.078, pos[2] - a.depth / 1000)]);
        dt = 0.9;
      }
      if (b.kind === 'release') {
        s.hold[arm] = null;
        s.jaw[arm] = 0.063;
        dt = 0.55;
      }
      if (b.kind === 'wait') dt = a.seconds;
      for (const hand of armNames) {
        if (s.hold[hand])
          s.parts[s.hold[hand]] = fk(hand, s.q[hand]).slice(0, 3);
      }
      let output = {};
      if (b.kind === 'locate') {
        const [x, y, z] = s.parts[s.part].map((m) => m * 1000);
        const part_pose = { frame: 'world', x, y, z, rx: 0, ry: 0, rz: 0 };
        output = { part_pose, grasp_pose: { ...part_pose, rx: 180 } };
      } else if (['move_to', 'home', 'insert'].includes(b.kind)) {
        output = {
          tcp_pose: {
            frame: arm + '_base',
            ...toBase(arm, transform(arm, s.q[arm])),
          },
        };
      } else if (['grasp', 'release'].includes(b.kind))
        output = { jaw_width: s.jaw[arm] * 1000 };
      else if (b.kind === 'wait') output = { elapsed: dt };
      else if (b.kind === 'read_state') {
        dt = 0.1;
        if (a.report !== 'joints')
          output.tcp_pose = {
            frame: arm + '_base',
            ...toBase(arm, transform(arm, s.q[arm])),
          };
        if (a.report !== 'pose') output.joints = s.q[arm].map((q) => q / rad);
      } else if (b.calc) {
        dt = 0.1;
        const value = Control.calculate(b.calc, s);
        output = { [Ports.outputsFor(b)[0]]: value };
        if (b.calc.store) s.locals[b.calc.store] = value;
      }
      if (b.out) s.values[b.out] = output;
      spans.push({
        id: b.id,
        lane,
        kind: b.kind,
        part: s.part,
        requestedPose,
        output,
        resolved: a,
        detail:
          b.kind === 'insert'
            ? '최대 ' + a.max_force + ' N'
            : b.kind === 'grasp'
              ? a.force + ' N · ' + a.closing_speed + ' mm/s'
              : b.kind === 'locate'
                ? Policy.label('camera', a.camera)
                : '',
        start: time,
        end: time + dt,
        arm,
        via,
        viaAt,
        from,
        to: clone(s),
      });
      time += dt;
    }
    return { spans, end: time, final: s };
  }
  function plan(blocks, variables = [], visionFailures = {}) {
    const initial = startState();
    initial.locals = Object.fromEntries(
      variables.map((v) => [v.name, clone(v.value)]),
    );
    const spans = [],
      stages = [],
      decisions = {},
      recoveries = [],
      issues = Ports.issues(blocks, variables).map((i) => ({
        ...i,
        input: true,
      }));
    let visits = 0,
      fault = null;
    function tick() {
      if (++visits > 512)
        throw Error(
          '미리보기 실행 한도(512단계)에 도달했습니다. 반복 횟수와 종료 조건을 확인하세요.',
        );
    }
    function run(list, state, time, lane, output) {
      for (const b of list) {
        if (fault) break;
        try {
          tick();
          if (b.kind === 'try') {
            const outcome = (decisions[b.id] ??= {});
            ({ final: state, end: time } = run(
              b.sections.attempt,
              state,
              time,
              lane,
              output,
            ));
            if (!fault) {
              outcome.route = '정상 완료';
              continue;
            }
            const raised = fault;
            const handler =
              raised.runtime &&
              b.sections.handlers.find(
                (h) => h.kind === 'except' || h.args.error_type === raised.type,
              );
            outcome.route =
              raised.type + ' → ' + (handler?.kind ?? '상위로 전달');
            if (handler) {
              decisions[handler.id] = { route: raised.type + ' 처리' };
              recoveries.push({
                ...raised,
                guard: b.id,
                handler: handler.id,
                kind: handler.kind,
                time,
              });
              fault = null;
              ({ final: state, end: time } = run(
                handler.sections.recover,
                state,
                time,
                lane,
                output,
              ));
            }
          } else if (b.sections) {
            const decision = (decisions[b.id] ??= { count: 0, yes: 0, no: 0 });
            if (b.kind === 'condition') {
              const side = Control.condition(b.test, state) ? 'yes' : 'no';
              decision[side]++;
              ({ final: state, end: time } = run(
                b.sections[side],
                state,
                time,
                lane,
                output,
              ));
            } else {
              const count =
                b.mode === 'count' ? Control.read(b.count, state) : 0;
              if (b.mode === 'count' && (!Number.isInteger(count) || count < 0))
                throw new Control.ExecutionError(
                  'ValueError',
                  '반복 횟수에는 0 이상의 정수가 필요합니다.',
                );
              for (
                let i = 0;
                !fault &&
                (b.mode === 'count'
                  ? i < count
                  : !Control.condition(b.test, state));
                i++
              ) {
                tick();
                decision.count++;
                ({ final: state, end: time } = run(
                  b.sections.body,
                  state,
                  time,
                  lane,
                  output,
                ));
              }
            }
          } else if (b.branches) {
            const stage = {
              id: b.id,
              kind: 'parallel',
              start: time,
              end: time,
              from: state,
              tracks: {},
              owners: {},
            };
            const joined = clone(state);
            let laneFault = null;
            for (const side of Policy.lanes) {
              const trackSpans = [];
              const track = run(
                b.branches[side],
                state,
                time,
                side,
                trackSpans,
              );
              if (fault) {
                if (!laneFault || !fault.runtime) laneFault = fault;
                fault = null;
              }
              stage.tracks[side] = { ...track, spans: trackSpans };
              stage.end = Math.max(stage.end, track.end);
              for (const key of [
                'q',
                'jaw',
                'hold',
                'targets',
                'selectedParts',
              ])
                joined[key][side] = track.final[key][side];
              for (const sp of trackSpans) {
                if (sp.outputName) joined.values[sp.outputName] = sp.output;
                if (sp.store) joined.locals[sp.store] = sp.to.locals[sp.store];
              }
              const claimed = new Set(
                [
                  state.hold[side],
                  ...trackSpans.map((sp) => sp.to.hold[side]),
                ].filter(Boolean),
              );
              for (const part of claimed) {
                if (stage.owners[part] && !laneFault)
                  laneFault = {
                    id: b.id,
                    input: true,
                    runtime: true,
                    type: 'RuntimeError',
                    label:
                      '두 분기가 같은 ' +
                      Policy.label('part', part) +
                      '을 파지합니다.',
                  };
                stage.owners[part] = side;
                joined.parts[part] = track.final.parts[part];
              }
            }
            fault = laneFault;
            stage.to = joined;
            if (stage.end > time) output.push(stage);
            state = joined;
            time = stage.end;
          } else {
            if (b.kind === 'locate' && visionFailures[b.id])
              throw new Control.ExecutionError(
                'LookupError',
                visionFailures[b.id],
              );
            const result = linear([b], state, time, lane);
            const sp = result.spans[0];
            sp.outputName = b.out;
            sp.store = b.calc?.store;
            spans.push(sp);
            output.push(sp);

            state = result.final;
            time = result.end;
          }
        } catch (error) {
          const runtime = error instanceof Control.ExecutionError;
          fault = {
            id: b.id,
            input: true,
            runtime,
            type: runtime ? error.name : null,
            label: Policy.types[b.kind].name + ' · ' + error.message,
          };
        }
      }
      return { end: time, final: state };
    }
    const result = run(blocks, initial, 0, null, stages);
    if (fault) issues.push(fault);
    return {
      spans,
      stages,
      total: result.end,
      issues,
      decisions,
      recoveries,
      fault,
      final: result.final,
    };
  }
  function mats(color, metalness = 0.12, roughness = 0.46) {
    return new THREE.MeshStandardMaterial({ color, metalness, roughness });
  }
  function mesh(geom, mat, parent, pos = [0, 0, 0]) {
    const x = new THREE.Mesh(geom, mat);
    x.position.set(...pos);
    parent.add(x);
    return x;
  }
  function box(parent, size, pos, mat) {
    return mesh(new THREE.BoxGeometry(...size), mat, parent, pos);
  }
  function cylinder(parent, rt, rb, h, pos, mat) {
    const x = mesh(new THREE.CylinderGeometry(rt, rb, h, 48), mat, parent, pos);
    x.rotation.x = pi / 2;
    return x;
  }
  function torus(parent, r, tube, pos, mat) {
    return mesh(new THREE.TorusGeometry(r, tube, 10, 56), mat, parent, pos);
  }
  function decode(s, T) {
    const raw = atob(s),
      u = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    return new T(u.buffer);
  }
  function makeRobot(arm, geometries, materials) {
    const base = new THREE.Group();
    base.position.set(...mounts[arm]);
    scene.add(base);
    const links = [],
      fingers = [];
    function attach(i, g) {
      for (const [kind, geo] of geometries[i]) mesh(geo, materials[kind], g);
    }
    attach(0, base);
    let g = base;
    joints.forEach(([x, y, z, rx], i) => {
      const outer = new THREE.Group();
      outer.position.set(x, y, z);
      outer.rotation.x = rx;
      g.add(outer);
      const joint = new THREE.Group();
      outer.add(joint);
      links.push(joint);
      attach(i + 1, joint);
      g = joint;
    });
    cylinder(g, 0.045, 0.045, 0.034, [0, 0, 0.117], materials[2]);
    box(g, [0.097, 0.055, 0.035], [0, 0, 0.149], materials[0]);
    for (const sign of [-1, 1]) {
      const finger = new THREE.Group();
      g.add(finger);
      box(finger, [0.012, 0.021, 0.055], [0, 0, 0.191], materials[1]);
      box(
        finger,
        [0.014, 0.021, 0.017],
        [-sign * 0.003, 0, 0.215],
        materials[2],
      );
      fingers.push(finger);
    }
    robot[arm] = { links, fingers };
  }
  function setCamera() {
    if (!camera) return;
    const { angle, tilt, r } = orbit;
    camera.position.set(
      target.x + r * Math.cos(tilt) * Math.cos(angle),
      target.y + r * Math.cos(tilt) * Math.sin(angle),
      target.z + r * Math.sin(tilt),
    );
    camera.lookAt(target);
    needsDraw = true;
    if (canvas && scene && robot.left && robot.right) draw();
  }
  function resetView() {
    orbit = { angle: -0.8, tilt: 0.43, r: 3.1 };
    cameraViews?.show('overview');
    setCamera();
  }
  function init(el) {
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'low-power',
      });
    } catch (e) {
      el.insertAdjacentHTML(
        'afterbegin',
        '<img class="fallback" src="assets/workcell.jpg" alt="M80 양팔 작업 셀"><span class="fallback-note">정지 뷰 · WebGL 미지원</span>',
      );
      cameraViews = CameraViews.attach(el, null);
      return false;
    }
    canvas = renderer.domElement;
    canvas.setAttribute(
      'aria-label',
      '마우스로 회전할 수 있는 Franka FR3 Duo 기구학 모델',
    );
    el.prepend(canvas);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.8));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x17242b);
    scene.fog = new THREE.FogExp2(0x17242b, 0.14);
    camera = new THREE.PerspectiveCamera(34, 1, 0.05, 25);
    camera.up.set(0, 0, 1);
    target = new THREE.Vector3(0.02, 0, 0.42);
    resetView();
    scene.add(new THREE.HemisphereLight(0xecf4ff, 0x738b92, 2.7));
    const sun = new THREE.DirectionalLight(0xffffff, 2.4);
    sun.position.set(1.5, -1.6, 3.4);
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0xa1dec9, 1.7);
    rim.position.set(-1.7, 1.5, 2.1);
    scene.add(rim);
    const floor = mesh(
      new THREE.PlaneGeometry(30, 30),
      mats(0x17242b, 0, 0.98),
      scene,
      [0, 0, -0.21],
    );
    const grid = new THREE.GridHelper(12, 72, 0x486069, 0x32464f);
    grid.rotation.x = pi / 2;
    grid.position.z = floor.position.z + 0.001;
    scene.add(grid);
    const base = mats(0x384a51),
      panel = mats(0x617278, 0.49),
      dark = mats(0x27383e),
      edge = mats(0x819096, 0.4),
      fixture = mats(0x41565c);
    box(scene, [1.36, 1.05, 0.042], [-0.12, 0, 0.047], panel);
    box(scene, [1.32, 1.01, 0.054], [-0.12, 0, 0.004], dark);
    for (const x of [-0.72, 0.48])
      for (const y of [-0.46, 0.46])
        box(scene, [0.045, 0.045, 0.18], [x, y, -0.105], base);
    for (let i = 0; i < 13; i++)
      box(scene, [1.34, 0.004, 0.003], [-0.12, -0.48 + i * 0.08, 0.069], dark);
    for (const y of [-0.521, 0.521])
      box(scene, [1.36, 0.011, 0.016], [-0.12, y, 0.053], edge);
    box(scene, [0.37, 0.75, 0.034], [-0.47, 0, 0.088], base);
    const gold = mats(0xeab778, 0.66, 0.32),
      green = mats(0x80d5b7, 0.33, 0.39);
    for (const p of parts) {
      const sp = shelf[p],
        jp = jig[p],
        r = p === 'small_ring' ? 0.026 : 0.038;
      box(scene, [0.125, 0.127, 0.037], [sp[0], sp[1], 0.089], fixture);
      cylinder(scene, 0.05, 0.056, 0.018, [sp[0], sp[1], 0.116], dark);
      rings[p] = torus(scene, r, 0.007, [...sp], gold);
      markers[p] = torus(scene, r + 0.025, 0.002, [sp[0], sp[1], 0.127], green);
      cylinder(scene, r + 0.014, r + 0.018, 0.021, [jp[0], jp[1], 0.09], edge);
      cylinder(scene, r - 0.009, r - 0.007, 0.022, [jp[0], jp[1], 0.107], dark);
    }
    const geometry = window.FR3_MESH.map((link) =>
      link.map(([t, p, i]) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute(
          'position',
          new THREE.BufferAttribute(
            Float32Array.from(decode(p, Int16Array), (v) => v / 1e4),
            3,
          ),
        );
        g.setIndex(new THREE.BufferAttribute(decode(i, Uint16Array), 1));
        g.computeVertexNormals();
        return [t, g];
      }),
    );
    const materials = [
      mats(0xf3f4ef, 0.05, 0.68),
      mats(0x79858c, 0.6),
      mats(0x2a363e),
      mats(0x51bfa0, 0.2),
    ];
    armNames.forEach((arm) => makeRobot(arm, geometry, materials));
    cameraViews = CameraViews.attach(el, {
      scene,
      renderer,
      overviewCamera: camera,
      redraw() {
        needsDraw = true;
        draw();
      },
    });
    let pointer = null;
    canvas.onpointerdown = (e) => {
      if (el.dataset.view !== 'overview') return;
      pointer = [e.clientX, e.clientY];
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = (e) => {
      if (!pointer || el.dataset.view !== 'overview') return;
      orbit.angle -= (e.clientX - pointer[0]) * 0.008;
      orbit.tilt = clamp(
        orbit.tilt + (e.clientY - pointer[1]) * 0.005,
        0.08,
        1.3,
      );
      pointer = [e.clientX, e.clientY];
      setCamera();
    };
    canvas.onpointerup = canvas.onpointercancel = () => (pointer = null);
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (el.dataset.view !== 'overview') return;
        e.preventDefault();
        orbit.r = clamp(orbit.r * Math.exp(e.deltaY * 0.0015), 1.2, 4);
        setCamera();
      },
      { passive: false },
    );
    new ResizeObserver(() => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      needsDraw = true;
      draw();
    }).observe(el);
    return true;
  }
  function interpolate(b, time) {
    const from = b?.from ?? startState(),
      to = b?.to ?? from;
    let t = b ? clamp((time - b.start) / (b.end - b.start), 0, 1) : 0;
    t = t * t * (3 - 2 * t);
    const sample = { q: {}, jaw: {}, parts: {} };
    for (const arm of armNames) {
      const q = from.q[arm].map((v, i) =>
        b?.via && arm === b.arm
          ? t < b.viaAt
            ? lerp(v, b.via[i], t / b.viaAt)
            : lerp(b.via[i], to.q[arm][i], (t - b.viaAt) / (1 - b.viaAt))
          : lerp(v, to.q[arm][i], t),
      );
      sample.q[arm] = q;
      sample.jaw[arm] = lerp(from.jaw[arm], to.jaw[arm], t);
    }
    for (const p of parts) {
      const hand = armNames.find((a) => from.hold[a] === p && to.hold[a] === p);
      const pos = hand
        ? fk(hand, sample.q[hand]).slice(0, 3)
        : from.parts[p].map((v, i) => lerp(v, to.parts[p][i], t));
      sample.parts[p] = pos;
    }
    return sample;
  }
  function sampleAt(plan, time) {
    const stage = plan.stages.find((st) => st.end > time) ?? plan.stages.at(-1);
    if (!stage) return { state: startState(), active: [] };
    if (stage.kind !== 'parallel')
      return {
        state: interpolate(stage, time),
        active: time < stage.end ? [stage] : [],
      };
    const state = { q: {}, jaw: {}, parts: { ...stage.from.parts } },
      active = [];
    for (const lane of Policy.lanes) {
      const track = stage.tracks[lane],
        sp = track.spans.find((s) => s.end > time) ?? track.spans.at(-1);
      const sample = sp ? interpolate(sp, time) : stage.from;
      state.q[lane] = sample.q[lane];
      state.jaw[lane] = sample.jaw[lane];
      for (const p of parts)
        if (stage.owners[p] === lane) state.parts[p] = sample.parts[p];
      if (sp && time < sp.end) active.push(sp);
    }
    return { state, active };
  }
  function frame(plan, time) {
    const { state, active } = sampleAt(plan, time);
    if (!renderer) return active;
    for (const arm of armNames) {
      robot[arm].links.forEach((j, i) => (j.rotation.z = state.q[arm][i]));
      robot[arm].fingers.forEach(
        (f, i) => (f.position.x = (i ? 1 : -1) * (state.jaw[arm] / 2 + 0.006)),
      );
    }
    for (const p of parts) {
      rings[p].position.set(...state.parts[p]);
      markers[p].visible = active.some(
        (b) => b.kind === 'locate' && b.part === p,
      );
    }
    needsDraw = true;
    draw();
    return active;
  }
  function draw() {
    if (renderer && needsDraw) {
      cameraViews.draw();
      needsDraw = false;
    }
  }
  function poseFor(blocks, indexOrId, variables = []) {
    const id = typeof indexOrId === 'number' ? blocks[indexOrId].id : indexOrId;
    return plan(blocks, variables).spans.find((b) => b.id === id)
      ?.requestedPose;
  }
  return { init, plan, frame, draw, resetView, poseFor };
})();
