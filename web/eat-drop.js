// 增量功能：把文件拖进来喂八爪鱼 —— 飞向头部吃掉，吃几个拉几个像素粑粑。
// 完全独立：不改 behavior.js / octopus.js / core.js，只在页面多引一个脚本。
// 只取文件的数量与名字，不读内容、不上传、不删除任何真实文件。
'use strict';
(() => {
  const active = () => typeof K.currentCreatureId === 'function' && K.currentCreatureId() === 'octopus';

  // ---- 像素贴图：低分辨率画布 + 最近邻放大，配合全局锯齿后处理出硬边像素块 ----
  function pixelTexture(paint, n = 16) {
    const c = document.createElement('canvas');
    c.width = c.height = n;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    paint(g, n);
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    return tex;
  }
  const px = (g, x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };

  // 文件：米白纸片 + 折角 + 几条"文字"横线
  const fileTex = pixelTexture(g => {
    px(g, 3, 1, 10, 14, '#3a3340');            // 像素描边
    px(g, 4, 2, 8, 12, '#f4f1e6');            // 纸面
    px(g, 10, 2, 2, 3, '#c9c4b4');            // 折角阴影
    px(g, 10, 2, 2, 2, '#ffffff');            // 折角高光
    for (let y = 6; y <= 12; y += 2) px(g, 5, y, y === 6 ? 6 : 5, 1, '#8f8a9e');
  });

  // 粑粑：经典三层叠起的便便，像素块拼接；两个白眼睛让它更呆萌
  const poopTex = pixelTexture(g => {
    px(g, 3, 10, 11, 4, '#5a3a20');            // 底层（深）
    px(g, 4, 9, 9, 2, '#7a5230');
    px(g, 4, 5, 9, 5, '#8a5f38');              // 中层
    px(g, 5, 4, 7, 2, '#a07446');
    px(g, 6, 2, 5, 3, '#a07446');              // 顶层
    px(g, 7, 1, 3, 1, '#c08d5c');
    px(g, 4, 11, 9, 1, '#a07446');            // 螺旋高光
    px(g, 6, 7, 5, 1, '#a07446');
    px(g, 7, 4, 3, 1, '#c08d5c');
    px(g, 6, 6, 1, 1, '#ffffff');             // 眼睛
    px(g, 9, 6, 1, 1, '#ffffff');
    px(g, 7, 8, 2, 1, '#3a2413');             // 嘴
  });

  // 咀嚼碎块：小紫色像素块
  const chewTex = pixelTexture(g => {
    px(g, 3, 3, 4, 4, '#c77dff');
    px(g, 3, 3, 4, 1, '#e6c0ff');
    px(g, 3, 6, 4, 1, '#9b4ee6');
  }, 10);

  const sprite = (tex, size, order = 60, depthTest = false) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest }));
    s.renderOrder = order;
    s.scale.set(size, size, 1);
    K.scene.add(s);
    return s;
  };

  const foods = [], chews = [], poops = [];
  let poopQueue = 0, lastPoop = 0;            // 吃几个拉几个：队列计数 + 上次排便时间
  let headPulse = 0;                          // 头部咀嚼弹动强度
  let eatOpen = 0, eatClose = 0;              // 吃东西张嘴：接近时渐开(0→1)，吞下后闭(1→0)
  let chewPhase = 0;                          // 咀嚼咬合相位，吞下后几次咬合
  // 排便用力状态机：0=待机 1=用力收拢(眼睛 ><) 2=拉出后放松。
  let poopPhase = 0, phaseT = 0, strain = 0;
  const hp = new THREE.Vector3(), bp = new THREE.Vector3();
  const worldHead = () => K.creature.head.getWorldPosition(hp);
  const worldBody = () => K.creature.body.getWorldPosition(bp);
  let hoverNear = false;                      // 拖动的文件是否在头部附近（dragover 驱动）
  const HOVER_RADIUS = 140;                   // 头部附近判定半径（屏幕像素），越大越容易触发
  function headOnScreen() {
    const v = worldHead().clone().project(K.camera);       // 头中心投影到 NDC
    return { x: (v.x + 1) * 0.5 * window.innerWidth, y: (1 - v.y) * 0.5 * window.innerHeight };
  }

  // 屏幕像素 → 世界坐标（落在头部所在的深度平面）
  function screenToWorld(x, y, z) {
    const v = new THREE.Vector3(x / window.innerWidth * 2 - 1, -(y / window.innerHeight * 2) + 1, 0.5);
    v.unproject(K.camera);
    const dir = v.sub(K.camera.position).normalize();
    const t = (z - K.camera.position.z) / dir.z;
    return K.camera.position.clone().addScaledVector(dir, t);
  }

  function spawnFood(x, y, i, n) {
    const z = worldHead().z;
    const start = screenToWorld(x + (i - (n - 1) / 2) * 16, y, z);
    const s = sprite(fileTex, 0.36, 60);
    s.position.copy(start);
    foods.push({ s, start, t: -i * 0.07, dur: 0.5 });
  }

  function chewAt(p) {
    for (let i = 0; i < 5; i++) {
      const s = sprite(chewTex, 0.1 + Math.random() * 0.06, 61);
      s.position.copy(p);
      const a = Math.random() * Math.PI * 2;
      chews.push({ s, t: 0, vx: Math.cos(a) * (0.5 + Math.random() * 0.5), vy: Math.sin(a) * 0.5 + 0.5 });
    }
  }

  function swallow() {
    const p = worldHead().clone();
    chewAt(p);
    headPulse = 1;
    poopQueue++;                               // 吃一个，欠一个粑粑
  }

  function spawnPoop() {
    // 落点对齐头中心正下方（键盘在 z=0.7~1.3，头在 z≈0.05）：往 -z 挪一点远离键盘，
    // 地面投影偏下，不再和键盘画面重叠。
    const h = worldHead(), b = worldBody();
    const s = sprite(poopTex, 0.46, 59, true);    // 粑粑开启深度测试：会被前面的手遮挡，藏在手后面
    // 水平落点对齐头中心 x，z 往后挪 0.5（键盘在 z=0.7~1.3，越往后屏幕越靠上、彻底离开键盘）；
    // 生成高度仍在身体旁(b.y)，不要从头顶冒出来。
    // x 中心比头右移 0.067（原 5px + 再 10px ≈ 屏幕 15px，远离左侧鼠标），随机散布不变
    s.position.set(h.x + 0.067 + (Math.random() - 0.5) * 0.16, b.y + 0.5, h.z - 0.5);
    poops.push({ s, vy: 0, rest: 0, ground: 0.045 });   // 落地高度比 0.07 略低，屏幕上往下约 3px
  }

  // ---- 拖放：只监听文件，拦截浏览器默认打开行为 ----
  window.addEventListener('dragover', e => {
    if (!active()) return;
    e.preventDefault();
    const h = headOnScreen();
    hoverNear = Math.hypot(e.clientX - h.x, e.clientY - h.y) < HOVER_RADIUS;
  });
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) hoverNear = false; }); // 拖出窗口
  window.addEventListener('drop', e => {
    if (!active()) return;
    e.preventDefault();
    hoverNear = false;                         // 松手后交给飞行/咀嚼逻辑接管张嘴
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    // 只用数量；文件名也不存，纯视觉喂食。
    const n = Math.min(files.length, 20);
    for (let i = 0; i < n; i++) spawnFood(e.clientX, e.clientY, i, n);
  });

  // ---- 自更新：位置/生命周期交给自己的 rAF，渲染仍由 behavior 的 loop 负责 ----
  let last = performance.now() / 1000;
  function update(now) {
    const dt = Math.min(0.05, now - last);
    last = now;
    if (window.cat && window.cat.feedFreeze) return;   // dev：冻结状态机，方便截图看表情

    // 飞行中的文件：抛物线飞向头部，到达即吃掉
    for (let i = foods.length - 1; i >= 0; i--) {
      const f = foods[i];
      f.t += dt;
      if (f.t < 0) continue;
      const u = Math.min(1, f.t / f.dur);
      const e = u * u * (3 - 2 * u);
      const target = worldHead();
      f.s.position.lerpVectors(f.start, target, e);
      f.s.position.y += Math.sin(u * Math.PI) * 0.55;   // 拱起的抛物弧
      const k = 1 - 0.5 * e;
      f.s.scale.set(0.36 * k, 0.36 * k, 1);
      // 文件快到嘴边时开始抬头张嘴（u>0.55 逐渐张开，越近张越大）
      if (u > 0.55 && eatClose <= 0) eatOpen = Math.max(eatOpen, (u - 0.55) / 0.45);
      if (u >= 1) {
        K.scene.remove(f.s);
        foods.splice(i, 1);
        swallow();
        eatClose = 0.6;                         // 吞下后保持张嘴咀嚼约 0.6s，再闭合
        chewPhase = 0;                          // 重置咀嚼相位
      }
    }

    // 咀嚼碎块：向外飞散并淡出
    for (let i = chews.length - 1; i >= 0; i--) {
      const c = chews[i];
      c.t += dt;
      c.s.position.x += c.vx * dt;
      c.s.position.y += c.vy * dt;
      c.vy -= 3 * dt;
      c.s.material.opacity = Math.max(0, 1 - c.t / 0.45);
      if (c.t > 0.45) { K.scene.remove(c.s); chews.splice(i, 1); }
    }

    // 头部咀嚼弹动：只动 scale，behavior 每帧只改 rotation/position，不冲突
    if (headPulse > 0) {
      headPulse = Math.max(0, headPulse - dt * 2.6);
      const q = Math.sin(headPulse * Math.PI);
      K.creature.head.scale.setScalar(1 + q * 0.16);
    } else if (active()) {
      K.creature.head.scale.setScalar(1);
    }

    // 排便状态机：吃几个拉几个。准备阶段收拢用力(眼睛 ><)，到点拉出，再放松舒展。
    if (poopPhase === 0 && poopQueue > 0 && now - lastPoop > 0.7) {
      poopPhase = 1; phaseT = 0; lastPoop = now;       // 进入"准备拉"
    }
    if (poopPhase === 1) {
      const PUSH = 0.55;                               // 用力蓄劲时长
      phaseT += dt;
      strain = Math.min(1, phaseT / PUSH);
      if (phaseT >= PUSH) {
        spawnPoop();                                   // 拉出：此刻正是表情最用力时
        poopQueue--;
        poopPhase = 2; phaseT = 0;
      }
    } else if (poopPhase === 2) {
      const RELAX = 0.6;                               // 拉完后放松时长
      phaseT += dt;
      strain = Math.max(0, 1 - phaseT / RELAX);
      if (phaseT >= RELAX) { strain = 0; poopPhase = 0; }
    }
    // 把用力/张嘴程度交给八爪鱼实现本身（不依赖当前选中生物）：切走时也能归零，切回来表情不会卡住。
    const octo = K.creatures && K.creatures.octopus;
    if (octo && typeof octo.setStrain === 'function') octo.setStrain(strain);
    // 递交全过程保持张嘴：拖动到头部附近、松手后飞行途中，都张着等（吃之前就张嘴，不是放下才张）
    const approaching = hoverNear || foods.length > 0;
    if (approaching && eatClose <= 0) {
      eatOpen = Math.min(1, eatOpen + dt * 7);
      chewPhase = 0;                            // 保持粉红口腔，不显示咀嚼波浪
    }
    // 吞下后闭嘴：保持 0.6s 大嘴咀嚼再合上；咀嚼期间推进咬合相位（约 3 次咬合）
    if (eatClose > 0) {
      eatClose = Math.max(0, eatClose - dt);
      chewPhase += dt * 5;                      // 5Hz ≈ 0.6s 内 3 次波浪起伏
    } else if (!approaching) {
      eatOpen = Math.max(0, eatOpen - dt * 5);
      if (eatOpen <= 0) chewPhase = 0;          // 完全闭合后才归零，避免下次张嘴误显示波浪
    }
    if (octo && typeof octo.setEat === 'function') octo.setEat(eatOpen);
    if (octo && typeof octo.setChew === 'function') octo.setChew(chewPhase);

    // 粑粑：重力落地 → 停留 3s → 淡出 1s
    for (let i = poops.length - 1; i >= 0; i--) {
      const p = poops[i];
      p.vy -= 3.2 * dt;
      p.s.position.y += p.vy * dt;
      if (p.s.position.y <= p.ground) {
        p.s.position.y = p.ground;
        p.s.scale.set(0.5, 0.4, 1);           // 落地压扁一点（放大后相应调大）
        p.rest += dt;
        if (p.rest > 3) {
          const fade = Math.max(0, 1 - (p.rest - 3) / 1);
          p.s.material.opacity = fade;
          if (fade <= 0) { K.scene.remove(p.s); poops.splice(i, 1); }
        }
      }
    }
  }
  function loop() { requestAnimationFrame(loop); update(performance.now() / 1000); }
  loop();

  // dev 调试入口：直接喂 n 个 / 读状态，方便测试（不必真拖文件）
  if (K.dev) {
    window.cat.feed = n => { for (let i = 0; i < (n || 1); i++) spawnFood(window.innerWidth / 2, window.innerHeight / 2, i, n || 1); };
    window.cat.feedStatus = () => ({ foods: foods.length, chews: chews.length, poops: poops.length, queue: poopQueue, phase: poopPhase, strain: +strain.toFixed(2), eat: +eatOpen.toFixed(2), chew: +chewPhase.toFixed(2), hover: hoverNear });
    window.cat.hoverTest = on => { hoverNear = !!on; };   // dev：模拟拖动文件靠近头部的悬停状态
    window.cat.feedTick = dt => update(last + dt);   // 确定性推进，供无头验证用
  }
})();
