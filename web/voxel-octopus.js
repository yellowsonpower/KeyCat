// 体素八爪鱼：把「粉色章鱼-骨架.glb」（vanilla glTF 2.0，26 骨 / 10 mesh / 3 动画）
// 作为第三个生物接进 KeyCat。实现与猫、像素八爪鱼一致的 creature 接口，behavior.js 无需改动。
//
// 与像素八爪鱼的区别：外观是真正的绑骨体素模型（skinned mesh），打字时旋转骨骼链去够键位，
// 眼睛仍是 KeyCat 接口（黑眼放大/眯眼 + 白点瞳孔），因此好奇眯眼、眨眼、视线跟随都照常工作。
// 注意：本文件只注册新 id 'voxel-octopus'，不触碰原 octopus.js / 'octopus' 实现。
'use strict';
(() => {
  const { V, clamp, smooth } = K;

  // GLB 还没异步解析完时，behavior.js 已经开始跑了；所有接口都要能在 rig 就绪前安全空转。
  let ready = false;

  const HOME = V(0.02, 0, 0.05);
  const RIG_SCALE = 0.55;              // GLB 的八爪鱼比猫大，缩到键盘后合适的尺度
  const BODY_H = 1.785 * RIG_SCALE;    // 头骨中心高度（head 骨在体素 y=21 → 21*0.085）

  // ---- 场景层级：body → rigGroup → GLB scene；headPivot/head 是行为层驱动的包装组 ----
  const body = new THREE.Group();
  body.position.copy(HOME);
  K.scene.add(body);

  const rigGroup = new THREE.Group();
  rigGroup.scale.setScalar(RIG_SCALE);
  body.add(rigGroup);

  const headPivot = new THREE.Group();
  headPivot.position.set(0, BODY_H, 0.06);
  body.add(headPivot);
  const head = new THREE.Group();
  headPivot.add(head);
  const NECK = headPivot.position.clone();

  const bend = { x: 0, z: 0, squash: 0 };
  const spineWeight = y => smooth(0.2, BODY_H, y) ** 1.6;
  const sink = y => smooth(0.2, BODY_H, y);

  function placeHead() {
    const w = spineWeight(NECK.y);
    headPivot.position.set(NECK.x + bend.x * w, NECK.y * (1 - bend.squash), NECK.z + bend.z * w);
  }
  function attach(local, out) {
    const w = spineWeight(local.y);
    body.updateMatrixWorld();
    return out.set(local.x + bend.x * w, local.y * (1 - bend.squash * sink(local.y)), local.z + bend.z * w)
      .applyMatrix4(body.matrixWorld);
  }
  function bendBody() { /* 蒙皮网格不做顶点弯曲，bend 通过 placeHead/attach 生效 */ }
  function placeCollar() { /* 没有项圈 */ }

  // ---- 眼睛：KeyCat 接口（黑眼 + 白点瞳孔），挂在 head 包装组上，跟随点头/歪头 ----
  // 体素版的定稿是「黑眼放大/眯眼 + 白色小点表示视线方向」，正好由 behavior.js 的
  // iris/pupil/shine/arc + squintOnCurious 驱动，无需搬 octo-expressions.mjs（ESM）。
  const eyeMat = color => new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false });
  const irisMat = eyeMat(0x18131c);   // 黑眼
  const pupilMat = eyeMat(0xf7fbff);  // 白点瞳孔（视线方向）
  const glintMat = eyeMat(0xffffff);
  const lidMat = eyeMat(0x18131c);    // 闭眼横线
  const EYE_X = 0.425 * RIG_SCALE, EYE_Y = 0.03, EYE_Z = 0.84 * RIG_SCALE;
  const eyes = [-1, 1].map(s => {
    const g = new THREE.Group();
    g.position.set(s * EYE_X, EYE_Y, EYE_Z);
    const iris = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), irisMat);
    iris.scale.set(0.26, 0.26, 1); iris.renderOrder = 10;
    const pupil = new THREE.Mesh(new THREE.PlaneGeometry(2, 1), pupilMat);
    pupil.scale.set(0.044, 0.11, 1); pupil.position.z = 0.002; pupil.renderOrder = 11;
    const shine = new THREE.Group();
    const glint = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), glintMat);
    glint.scale.set(0.02, 0.02, 1); glint.position.set(-0.03, 0.05, 0.004); glint.renderOrder = 12;
    shine.add(glint);
    const arc = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.022), lidMat);
    arc.position.z = 0.004; arc.visible = false; arc.renderOrder = 13;
    g.add(iris, pupil, shine, arc);
    head.add(g);
    return { s, group: g, iris, pupil, shine, arc };
  });

  const blushMat = new THREE.MeshBasicMaterial({ color: '#f08a8a', transparent: true, opacity: 0, depthTest: false });
  const look = { hue: 0, light: 0, blush: false };
  const tint = new THREE.Color();
  const WHITE = new THREE.Color(1, 1, 1);
  let voxelMat = null;
  function applyTint() {
    if (!voxelMat) return;
    const h = ((look.hue % 360) + 360) % 360 / 360, l = look.light || 0;
    if (!h && !l) { voxelMat.color.setRGB(1, 1, 1); return; }
    tint.setHSL((0.92 + h) % 1, 0.35, clamp(0.5 + l * 0.5, 0, 1));
    tint.lerp(WHITE, 0.7);
    voxelMat.color.copy(tint);
  }
  function setLook(o) {
    Object.assign(look, o);
    blushMat.opacity = look.blush ? 0.35 : 0;
    applyTint();
  }

  // ---- 手：8 条触手全部接线 —— 1 条专职鼠标手 + 7 条打字腿 ----
  // id6 正左抓鼠标；其余 7 条(id0..5,7)依次接 behavior 的 VT0..VT6 打字通道，轮流压键。
  // shoulderLocal 按各自方位放在头底一圈；channel 只有体素版读，猫/像素八爪鱼不受影响。
  const shoulderOf = id => {
    const a = Math.PI * 2 * id / 8;
    return V(Math.sin(a) * 0.23, 0.7, Math.cos(a) * 0.23);
  };
  const arms = [
    { id: 6, s: -1, channel: 'L',   shoulderLocal: shoulderOf(6), shoulder: V() },  // 专职鼠标手
    { id: 0, s: -1, channel: 'VT0', shoulderLocal: shoulderOf(0), shoulder: V() },  // 打字腿（兼尾巴/空格）
    { id: 1, s: 1,  channel: 'VT1', shoulderLocal: shoulderOf(1), shoulder: V() },
    { id: 2, s: 1,  channel: 'VT2', shoulderLocal: shoulderOf(2), shoulder: V() },
    { id: 3, s: 1,  channel: 'VT3', shoulderLocal: shoulderOf(3), shoulder: V() },
    { id: 4, s: 1,  channel: 'VT4', shoulderLocal: shoulderOf(4), shoulder: V() },
    { id: 5, s: -1, channel: 'VT5', shoulderLocal: shoulderOf(5), shoulder: V() },
    { id: 7, s: -1, channel: 'VT6', shoulderLocal: shoulderOf(7), shoulder: V() },
  ];
  const handTargets = {};
  const handActive = {};
  function updateArm(arm, pawPos, active) {
    handTargets[arm.id] = pawPos.clone ? pawPos.clone() : V(pawPos.x, pawPos.y, pawPos.z);
    handActive[arm.id] = !!active;   // 第三参数由 behavior 提供；猫/像素版不读、互不影响
  }

  // ---- 骨骼与 CCD 求解 ----
  // 每条触手 3 节骨 tentacle_i_1..3；末端标记挂在最后一节骨上，位置取贝塞尔 t=2/3→1 的差。
  let headBone = null;
  const chains = [], tips = [];
  const TAIL_INDEX = 0;                // 第 0 条（正前方）：打字腿 VT0，兼空格键与拍桌
  const tv1 = V(), tv2 = V(), ta = V(), tb = V();
  const qTmp = new THREE.Quaternion(), qDamp = new THREE.Quaternion();
  const qParent = new THREE.Quaternion(), qLocal = new THREE.Quaternion();
  const qIdle = new THREE.Quaternion();
  // 每条腿的抓取权重 0..1：active（打字/抓鼠标/够空格）时→1，空闲时→0。
  // active 时保留上一帧骨骼姿态、让 CCD 跨帧累积（这是能真正够到键位的关键）；
  // 空闲时把骨骼朝待机摆动姿态 slerp，平滑归位而不是每帧硬重置。
  const grip = new Array(8).fill(0);
  const CCD_ITER = 10, CCD_STRENGTH = 0.85;

  function bezier(t) {
    const u = 1 - t;
    return {
      r: u * u * u * 2.5 + 3 * u * u * t * 3 + 3 * u * t * t * 24 + t * t * t * 28,
      y: u * u * u * 15 + 3 * u * u * t * 10 + 3 * u * t * t * 7,
    };
  }

  function onLoaded(gltf) {
    const scene = gltf.scene;
    rigGroup.add(scene);
    // KeyCat 场景没有灯光，StandardMaterial 会全黑：统一换成顶点色 BasicMaterial。
    voxelMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    applyTint();
    let headMesh = null;
    const tentMeshes = [];
    scene.traverse(o => {
      if (!o.isMesh) return;
      o.material = voxelMat;
      o.frustumCulled = false;
      if (o.name === 'Eyes') o.visible = false;      // 静态黑眼换成可缩放的表情眼
      else if (o.name === 'Head') headMesh = o;
      else if (o.name.startsWith('Tentacle_')) tentMeshes.push(o);
      // GLB 的 COLOR_0 是线性值，r128 默认 LinearEncoding 不加转换会偏暗；
      // 手动做 linear→sRGB，让粉色与原预览 / 精灵堆叠版一致（不碰 renderer 的全局设置）。
      const col = o.geometry && o.geometry.attributes && o.geometry.attributes.color;
      if (col) {
        for (let i = 0; i < col.count; i++) {
          for (let k = 0; k < 3; k++) {
            const c = col.array[i * 3 + k];
            col.array[i * 3 + k] = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
          }
        }
        col.needsUpdate = true;
      }
    });
    headBone = scene.getObjectByName('head') || null;

    for (let i = 0; i < 8; i++) {
      const chain = [1, 2, 3].map(k => scene.getObjectByName(`tentacle_${i}_${k}`));
      chains[i] = chain;
      const b3 = chain[2];
      const tip = new THREE.Object3D();
      if (b3) {
        const a = (Math.PI * 2 * i) / 8;
        const pB = bezier(2 / 3), pT = bezier(1);
        const dr = (pT.r - pB.r) * 0.085, dy = (pT.y - pB.y) * 0.085;
        tip.position.set(Math.sin(a) * dr, dy, Math.cos(a) * dr);
        b3.add(tip);
      }
      tips[i] = tip;
    }

    petMeshes.length = 0;
    petMeshes.push(headMesh, ...eyes.map(e => e.iris));
    dragMeshes.length = 0;
    dragMeshes.push(headMesh, ...tentMeshes);
    ready = true;
    body.visible = wasVisible;
  }

  const petMeshes = [], dragMeshes = [];
  let wasVisible = true;
  const setVisible = v => { wasVisible = v; body.visible = v; };

  // 加载失败时也要留个可见的默认生物，避免黑屏；失败信息只进控制台。
  function onError(err) { console.error('[voxel-octopus] GLB load failed', err); }

  if (typeof window.VOXEL_OCTO_GLB === 'string' && THREE.GLTFLoader) {
    const b64 = window.VOXEL_OCTO_GLB.split(',')[1];
    const bin = atob(b64), buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    new THREE.GLTFLoader().parse(buf.buffer, '', onLoaded, onError);
  } else {
    console.error('[voxel-octopus] missing VOXEL_OCTO_GLB or GLTFLoader');
  }

  // CCD：从末端往根部逐节旋转，让 tip 逼近 world 目标。strength 做阻尼，避免抽搐。
  function ccd(chain, tip, target, iterations, strength) {
    if (!chain[0] || !tip.parent) return;
    for (let it = 0; it < iterations; it++) {
      for (let j = chain.length - 1; j >= 0; j--) {
        const bone = chain[j];
        bone.updateWorldMatrix(true, false);
        tip.updateWorldMatrix(true, false);
        bone.getWorldPosition(tv1);
        tip.getWorldPosition(tv2);
        ta.subVectors(tv2, tv1);
        tb.subVectors(target, tv1);
        if (ta.lengthSq() < 1e-8 || tb.lengthSq() < 1e-8) continue;
        qTmp.setFromUnitVectors(ta.normalize(), tb.normalize());
        qDamp.identity().slerp(qTmp, strength);
        // 世界空间的旋转增量换回骨骼局部：p^-1 * dq * p，再从左侧乘到骨骼朝向上。
        bone.parent.getWorldQuaternion(qParent);
        qLocal.copy(qParent).invert().multiply(qDamp).multiply(qParent);
        bone.quaternion.premultiply(qLocal).normalize();
      }
    }
  }

  function updateTail(time, sway, sleep, thump = 0, lift = 0, lash = 0, reach = 0, reachTip = null) {
    if (!ready) return;
    // 行为层写入 headPivot/head 包装组的俯仰/偏航/歪头，同步到真正的头骨（连触手一起摆）。
    if (headBone) {
      headBone.rotation.copy(headPivot.rotation);
      headBone.rotation.z += head.rotation.z;
    }
    rigGroup.updateMatrixWorld(true);

    const amp = (0.02 + 0.05 * clamp(sway, 0, 2)) * (1 - 0.6 * sleep);
    const tailChain = chains[TAIL_INDEX];

    for (let i = 0; i < 8; i++) {
      const chain = chains[i];
      if (!chain[0]) continue;

      // 空格优先：尾巴(i=0)够空格时覆盖它作为打字腿的普通目标；否则按手是否 active 决定抓取。
      const isTail = i === TAIL_INDEX;
      const tailReach = isTail && reach > 0.001 && reachTip;
      const goalGrip = tailReach ? 1 : (handActive[i] ? 1 : 0);
      // 上升快（约2帧到位，触手立即伸出）、下降慢（松键后平滑收回，不突兀）。
      const gripSpeed = goalGrip > grip[i] ? 0.55 : 0.12;
      grip[i] += (goalGrip - grip[i]) * gripSpeed;

      // 待机摆动：grip > 0.4 时完全不回待机，让 CCD 全权控制——动作干脆、幅度大。
      if (grip[i] < 0.4) {
        const a = Math.PI * 2 * i / 8;
        const tx = Math.cos(a), tz = -Math.sin(a), rx = Math.sin(a), rz = Math.cos(a);
        for (let k = 1; k <= 3; k++) {
          const bone = chain[k - 1];
          if (!bone) continue;
          const w = k / 3;
          const up = amp * Math.sin(time * 0.9 + i * 0.7 + k * 0.5) * w;
          const side = amp * 0.6 * Math.sin(time * 1.1 + i + k * 0.6) * w;
          qIdle.setFromAxisAngle(V(tx, 0, tz), up).multiply(qTmp.setFromAxisAngle(V(rx, 0, rz), side));
          bone.quaternion.slerp(qIdle, (1 - grip[i] / 0.4) * 0.3);
        }
      }

      // 抓取目标：尾巴够空格用 reachTip；其余用 behavior 传来的爪世界坐标。
      let target = tailReach ? reachTip : (handActive[i] && handTargets[i] ? handTargets[i] : null);
      if (target && grip[i] > 0.05) {
        rigGroup.updateMatrixWorld(true);
        // CCD 始终全力够键，不随 grip 衰减——只要在抓取就全力伸出，肉眼明显。
        const strength = CCD_STRENGTH * (tailReach ? reach : 1);
        ccd(chain, tips[i], target, CCD_ITER, strength);
      }
    }

    // 生气拍桌：叠加在尾巴末端的 lift/lash（与抓取分开，互不干扰）。
    if (thump > 0.001 && tailChain[2]) {
      tailChain[2].quaternion.multiply(qTmp.setFromAxisAngle(V(0, 0, 1), lash * 0.4));
      if (tailChain[1]) tailChain[1].quaternion.multiply(qTmp.setFromAxisAngle(V(1, 0, 0), -lift * 0.5));
    }
  }

  function tailTip(out) {
    if (!ready || !tips[TAIL_INDEX] || !tips[TAIL_INDEX].parent) return out.copy(body.position);
    rigGroup.updateMatrixWorld(true);
    return tips[TAIL_INDEX].getWorldPosition(out);
  }

  const impl = {
    body, home: HOME, headPivot, head, ears: [], eyes, whiskers: [], hind: [],
    arms, blushMat, setVisible,
    bend, bendBody, attach, placeHead, placeCollar,
    tailTip, petMeshes, dragMeshes,
    updateArm, updateTail, setLook, look,
    squintOnCurious: true,   // 好奇时眯眼（近视使劲看清），与像素八爪鱼一致
  };
  K.registerCreature('voxel-octopus', impl);
  K.voxelOctopus = impl;
})();
