// 增量功能：八爪鱼吃掉 md 文件后，调用 DeepSeek 把 md 整理成 wiki 页面落盘，并生成知识图谱。
// 完全独立：不改 behavior.js / octopus.js / core.js / eat-drop.js，只在页面多引一个脚本。
// 当前只处理 .md 文件，不做问答；没有 Key 时降级为纯规则整理，功能不中断。
'use strict';
(() => {
  const KEY_STORE = 'keycat.wiki.key';        // localStorage: DeepSeek API Key
  const ON_STORE = 'keycat.wiki.enabled';     // localStorage: Wiki 功能开关
  const MODEL = 'deepseek-chat';
  const API_URL = 'https://api.deepseek.com/chat/completions';
  const inTauri = typeof window.__TAURI_INTERNALS__ !== 'undefined';

  const state = {
    key: localStorage.getItem(KEY_STORE) || '',
    enabled: localStorage.getItem(ON_STORE) === '1',
    dirHandle: null,        // FileSystemDirectoryHandle，存 IndexedDB
    graphOpen: false,
  };
  const active = () => typeof K.currentCreatureId === 'function' && K.currentCreatureId() === 'octopus';

  // ---- IndexedDB：只存目录句柄（FileSystemHandle 可结构化克隆，不能存 localStorage）----
  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('keycat-wiki', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function dbGet(k) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const r = db.transaction('kv', 'readonly').objectStore('kv').get(k);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function dbSet(k, v) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(v, k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  async function restoreDir() {
    try {
      const h = await dbGet('dir');
      if (h && await h.queryPermission({ mode: 'readwrite' }) === 'granted') state.dirHandle = h;
    } catch (_) { /* 权限已失效：等用户重新点“选择 Wiki 目录” */ }
  }

  // ---- 头顶气泡：复用场景里的 3D sprite，位置跟着头，几秒后淡出 ----
  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function bubble(text) {
    if (!K.scene || !K.creature || !K.creature.head) return;
    const c = document.createElement('canvas');
    c.width = 512; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(28,22,36,0.92)';
    roundRect(g, 8, 18, 496, 92, 24); g.fill();
    g.strokeStyle = '#f29ac6'; g.lineWidth = 4; g.stroke();
    g.fillStyle = '#fff5fb';
    g.font = 'bold 44px "Microsoft YaHei", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 256, 65);
    const tex = new THREE.CanvasTexture(c);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    s.renderOrder = 80;
    const h = K.creature.head.getWorldPosition(new THREE.Vector3());
    s.position.set(h.x, h.y + 0.85, h.z);
    s.scale.set(1.7, 0.43, 1);
    K.scene.add(s);
    const t0 = performance.now();
    (function anim() {
      const age = (performance.now() - t0) / 1000;
      s.position.y = h.y + 0.85 + age * 0.25;
      s.material.opacity = age < 0.2 ? age / 0.2 : age > 2.4 ? Math.max(0, 1 - (age - 2.4) / 0.8) : 1;
      if (age > 3.2) { K.scene.remove(s); tex.dispose(); s.material.dispose(); return; }
      requestAnimationFrame(anim);
    })();
  }

  // ---- 文件读写：目录 → raw/sources（原文） + wiki/<类型>/*.md（页面） + index.md / log.md ----
  // 页面类型借鉴 llm_wiki：frontmatter 的 type 决定目录和图谱颜色，不认识的类型归 concept。
  const TYPE_DIR = { source: 'sources', entity: 'entities', concept: 'concepts',
    comparison: 'comparisons', query: 'queries', synthesis: 'synthesis', finding: 'findings' };
  const TYPE_COLOR = { source: '#fb923c', entity: '#60a5fa', concept: '#c084fc',
    comparison: '#2dd4bf', query: '#4ade80', synthesis: '#f87171', finding: '#a855f7', other: '#94a3b8' };
  const normType = t => TYPE_DIR[String(t || '').toLowerCase().trim()] ? String(t).toLowerCase().trim() : 'concept';
  const safeName = s => (s || 'untitled').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
  // Tauri 下用 IPC 让 Rust 落盘；网页下用浏览器的 File System Access API。
  // 两种后层的 dir 参数统一成"相对 wiki 根目录的路径字符串"：网页版额外映射成目录句柄。
  const wikiIpc = msg => window.webkit.messageHandlers.wiki.postMessage(msg);
  async function subDir(root, name) {
    if (inTauri) return root ? root + '/' + name : name;
    return root.getDirectoryHandle(name, { create: true });
  }
  async function writeText(dir, name, text) {
    if (inTauri) {
      const path = dir ? dir + '/' + name : name;
      const r = await wikiIpc({ action: 'write', path, text });
      if (!r || !r.ok) throw new Error((r && r.error) || 'wiki write failed');
      return;
    }
    const f = await dir.getFileHandle(name, { create: true });
    const w = await f.createWritable();
    await w.write(text); await w.close();
  }
  async function readPages(dir, out = []) {
    // 递归读 wiki/ 及其子目录（entities / concepts / sources ...），跳过索引和日志
    if (inTauri) {
      const r = await wikiIpc({ action: 'list', path: dir || '' });
      if (!r || !r.ok) return out;
      for (const e of r.entries || []) {
        const rel = dir ? dir + '/' + e.name : e.name;
        if (e.kind === 'directory') { await readPages(rel, out); continue; }
        if (!e.name.endsWith('.md') || e.name === 'index.md' || e.name === 'log.md') continue;
        const rr = await wikiIpc({ action: 'read', path: rel });
        if (!rr || !rr.ok) continue;
        const text = rr.text;
        const title = (text.match(/^title:\s*(.+)$/m) || [])[1] || e.name.replace(/\.md$/, '');
        const type = (text.match(/^type:\s*(.+)$/m) || [])[1] || 'other';
        const summary = (text.match(/^>\s*(.+)$/m) || [])[1] || '';
        const links = [...text.matchAll(/\[\[([^\]]+)\]\]/g)].map(m => m[1]);
        out.push({ name: e.name, title, type: type.trim().toLowerCase(), summary, links, text });
      }
      return out;
    }
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') { await readPages(h, out); continue; }
      if (!name.endsWith('.md') || name === 'index.md' || name === 'log.md') continue;
      const text = await (await h.getFile()).text();
      const title = (text.match(/^title:\s*(.+)$/m) || [])[1] || name.replace(/\.md$/, '');
      const type = (text.match(/^type:\s*(.+)$/m) || [])[1] || 'other';
      const summary = (text.match(/^>\s*(.+)$/m) || [])[1] || '';
      const links = [...text.matchAll(/\[\[([^\]]+)\]\]/g)].map(m => m[1]);
      out.push({ name, title, type: type.trim().toLowerCase(), summary, links, text });
    }
    return out;
  }
  async function listTitles() {
    if (state.dirHandle === null || state.dirHandle === undefined) return [];
    try { return (await readPages(await subDir(state.dirHandle, 'wiki'))).map(p => p.title); }
    catch (_) { return []; }
  }

  // ---- 生成 wiki 页面：API 优先，失败/无 Key 时用规则降级 ----
  // 规则版类型启发式：原稿/笔记/摘要归 source，标题里像专名的归 entity，其余 concept
  function guessType(name, title) {
    const n = name + title;
    if (/原稿|笔记|摘要|日志|记录/.test(n)) return 'source';
    if (/^[A-Z0-9][A-Za-z0-9.+#\- ]{2,}$/i.test(title) || /PySide6|DeepSeek|OpenAI|Function\s*Calling/i.test(n)) return 'entity';
    return 'concept';
  }
  function rulePage(name, text) {
    const lines = text.split(/\r?\n/);
    // 优先用 md 的一级标题做页面名，图谱的 [[链接]] 才对得上；没有才退回文件名
    const h1 = lines.find(l => /^#\s+/.test(l));
    const title = h1 ? h1.replace(/^#\s*/, '').trim() : name.replace(/\.md$/i, '');
    const firstPara = lines.find(l => l.trim() && !/^#/.test(l)) || '';
    const points = lines.filter(l => /^#{1,3}\s+/.test(l)).map(l => l.replace(/^#+\s*/, ''));
    const links = [...text.matchAll(/\[\[([^\]]+)\]\]/g)].map(m => m[1]);
    return { title, type: guessType(name, title), summary: firstPara.slice(0, 120),
      points: points.slice(0, 12), links, fallback: true };
  }
  async function apiPage(name, text, titles) {
    // Tauri 下 Key 存在 Rust 配置里，现取现用，不进 localStorage
    if (inTauri) {
      const r = await wikiIpc({ action: 'key' });
      state.key = (r && r.key) || '';
    }
    const prompt = [
      '你是 wiki 整理助手。已有 wiki 页面标题：' + (titles.join('、') || '无') + '。',
      '把下面这篇 md 笔记整理成一个 wiki 页面。只输出一个 JSON 对象，格式：',
      '{"title":"页面标题","type":"页面类型","summary":"一段话摘要","points":["要点1","要点2"],"links":["已有页面标题"]}',
      'type 必须是这几种之一：source（原始笔记/摘要）、entity（有名字的具体事物，如工具/项目/人物）、concept（想法/方法/规则/抽象）。',
      'links 只能从"已有 wiki 页面标题"里选，最多 3 个，没有就空数组。',
      '笔记内容：\n' + text.slice(0, 10000),
    ].join('\n');
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + state.key },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.3,
        response_format: { type: 'json_object' },
      }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const obj = JSON.parse(data.choices[0].message.content);
    return {
      title: String(obj.title || name.replace(/\.md$/i, '')).slice(0, 80),
      type: normType(obj.type || guessType(name, String(obj.title || ''))),
      summary: String(obj.summary || '').slice(0, 300),
      points: (Array.isArray(obj.points) ? obj.points : []).slice(0, 12).map(String),
      links: (Array.isArray(obj.links) ? obj.links : []).slice(0, 6).map(String),
      fallback: false,
    };
  }
  // ---- 落盘独立知识图谱 HTML：自包含（双击可开），数据与 wiki 同目录 ----
  function buildGraphHtml(pages) {
    // 把节点/边/配色内嵌进脚本；正文里的 < 转义，防止 </script> 提前闭合
    const safeJson = s => JSON.stringify(s).replace(/</g, '\\u003c');
    const nodes = pages.map(p => ({ id: p.title, type: p.type, text: p.text.slice(0, 3000) }));
    const titles = new Set(nodes.map(n => n.id));
    const links = [];
    pages.forEach(p => p.links.forEach(l => { if (p.title !== l && titles.has(l)) links.push([p.title, l]); }));
    const data = safeJson({ nodes, links, colors: TYPE_COLOR });
    // 图例只列实际出现的类型
    const legend = [...new Set(nodes.map(n => n.type))].map(t =>
      '<span><i style="background:' + (TYPE_COLOR[t] || TYPE_COLOR.other) + '"></i>' + t + '</span>').join('');
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>知识图谱 · KeyCat Wiki</title>
<style>
html,body{margin:0;height:100%;overflow:hidden;background:#12101a;color:#f4eefb;font:14px/1.5 "Microsoft YaHei",sans-serif}
#top{position:fixed;left:0;right:0;top:0;height:52px;padding:0 18px;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;background:rgba(36,28,48,.92);border-bottom:1px solid #4a3a5e;z-index:2}
#top b{font-weight:500;font-size:15px}#top span{color:#c9a6e8;font-size:12px}
#legend{position:fixed;left:18px;top:62px;display:flex;gap:16px;font-size:12px;z-index:2}
#legend i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:5px;vertical-align:-1px}
canvas{display:block;width:100%;height:100%;cursor:grab}canvas:active{cursor:grabbing}
#panel{position:fixed;right:14px;top:66px;width:340px;max-height:calc(100% - 84px);overflow:auto;box-sizing:border-box;padding:14px 16px;display:none;background:rgba(30,23,40,.96);border:1px solid #8a55c4;border-radius:12px;z-index:3}
#panel h3{margin:0 0 8px;font-weight:500;font-size:15px;color:#f29ac6}
#panel pre{margin:0;white-space:pre-wrap;word-break:break-word;font:13px/1.7 "Microsoft YaHei",sans-serif;color:#e8dff2}
#panel .close{float:right;cursor:pointer;border:0;background:#5b2f8c;color:#fff;border-radius:5px;padding:2px 9px;font-size:12px}
#hint{position:fixed;left:14px;bottom:12px;color:#8f7fa6;font-size:12px;z-index:2}
</style></head><body>
<div id="top"><b>知识图谱 · KeyCat Wiki</b><span id="stat"></span></div>
<div id="legend">${legend}</div>
<canvas id="cv"></canvas>
<div id="panel"><button class="close" onclick="document.getElementById('panel').style.display='none'">关闭</button><h3 id="ptitle"></h3><pre id="pbody"></pre></div>
<div id="hint">拖动节点可移动 · 单击节点看 wiki 内容 · 滚轮缩放</div>
<script>
const DATA=${data},NODES=DATA.nodes,LINKS=DATA.links,COLORS=DATA.colors;
const idx=new Map(NODES.map((n,i)=>[n.id,i]));
const edges=LINKS.map(([a,b])=>[idx.get(a),idx.get(b)]).filter(e=>e[0]!=null&&e[1]!=null);
document.getElementById('stat').textContent=NODES.length+' 个页面 · '+edges.length+' 条链接';
const cv=document.getElementById('cv'),g=cv.getContext('2d');
let W=0,H=0,scale=1,drag=null,hover=null;
let pos=NODES.map(()=>({x:0,y:0,vx:0,vy:0}));
function resize(){W=cv.width=innerWidth;H=cv.height=innerHeight;if(!pos[0].x){const cx=W/2,cy=H/2;NODES.forEach((n,i)=>{pos[i].x=cx+Math.cos(i*2.4)*(70+i*9);pos[i].y=cy+Math.sin(i*2.4)*(70+i*9);});}}
addEventListener('resize',resize);resize();
function step(){const cx=W/2,cy=H/2;
for(let i=0;i<pos.length;i++)for(let j=i+1;j<pos.length;j++){const a=pos[i],b=pos[j];let dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;const f=2600/(d*d);a.vx-=dx/d*f;a.vy-=dy/d*f;b.vx+=dx/d*f;b.vy+=dy/d*f;}
edges.forEach(([i,j])=>{const a=pos[i],b=pos[j];const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy)||1;const f=(d-150)*0.012;a.vx+=dx/d*f;a.vy+=dy/d*f;b.vx-=dx/d*f;b.vy-=dy/d*f;});
pos.forEach(p=>{p.vx+=(cx-p.x)*0.0016;p.vy+=(cy-p.y)*0.0016;p.vx*=0.85;p.vy*=0.85;if(drag&&p===drag)return;p.x+=p.vx;p.y+=p.vy;});}
function draw(){step();g.clearRect(0,0,W,H);g.save();g.translate(W/2,H/2);g.scale(scale,scale);g.translate(-W/2,-H/2);
g.strokeStyle='#8a55c4';g.lineWidth=1.2;edges.forEach(([i,j])=>{const a=pos[i],b=pos[j];g.beginPath();g.moveTo(a.x,a.y);g.lineTo(b.x,b.y);g.stroke();});
pos.forEach((p,i)=>{const r=17;g.beginPath();g.arc(p.x,p.y,r,0,Math.PI*2);g.fillStyle=COLORS[NODES[i].type]||COLORS.other;g.fill();g.lineWidth=2;g.strokeStyle='#201827';g.stroke();
if(hover===i){g.beginPath();g.arc(p.x,p.y,r+5,0,Math.PI*2);g.strokeStyle='#fff';g.lineWidth=1;g.stroke();}
g.fillStyle='#f4eefb';g.font='12px sans-serif';g.textAlign='center';g.fillText(NODES[i].id.length>10?NODES[i].id.slice(0,9)+'…':NODES[i].id,p.x,p.y+r+16);});
g.restore();requestAnimationFrame(draw);}
draw();
function toWorld(e){const r=cv.getBoundingClientRect();return{x:(e.clientX-r.left-W/2)/scale+W/2,y:(e.clientY-r.top-H/2)/scale+H/2};}
function pick(e){const m=toWorld(e);for(let i=pos.length-1;i>=0;i--){if(Math.hypot(pos[i].x-m.x,pos[i].y-m.y)<24)return i;}return null;}
cv.addEventListener('mousedown',e=>{const i=pick(e);if(i!=null){drag=pos[i];drag._moved=false;}});
cv.addEventListener('mousemove',e=>{hover=pick(e);if(drag){const m=toWorld(e);drag.x=m.x;drag.y=m.y;drag._moved=true;}});
addEventListener('mouseup',e=>{if(drag){const i=pos.indexOf(drag);if(!drag._moved&&i>=0)show(i);drag=null;}});
cv.addEventListener('wheel',e=>{e.preventDefault();scale=Math.max(.5,Math.min(2,scale+(e.deltaY>0?-0.1:0.1)));},{passive:false});
function show(i){document.getElementById('ptitle').textContent=NODES[i].id+' · '+NODES[i].type;document.getElementById('pbody').textContent=NODES[i].text;document.getElementById('panel').style.display='block';}
</script></body></html>`;
  }

  async function consume(name, text) {
    const titles = await listTitles();
    let page, note = '';
    try {
      if (!state.key) throw new Error('no key');
      page = await apiPage(name, text, titles);
    } catch (err) {
      page = rulePage(name, text);
      note = '（规则版）';
    }
    if (!state.dirHandle) { bubble('未选 Wiki 目录'); return page; }
    // 原文备份
    const rawDir = await subDir(await subDir(state.dirHandle, 'raw'), 'sources');
    await writeText(rawDir, safeName(name), text);
    // wiki 页面：按 type 分目录（wiki/entities/、wiki/concepts/、wiki/sources/ ...）
    const wikiDir = await subDir(state.dirHandle, 'wiki');
    const typeDirName = TYPE_DIR[page.type] || 'concepts';
    const typeDir = await subDir(wikiDir, typeDirName);
    const slug = safeName(name.replace(/\.md$/i, '')) + '.md';
    const body = [
      '---',
      'type: ' + page.type,
      'title: ' + page.title,
      'sources:',
      '  - raw/sources/' + safeName(name),
      'created: ' + new Date().toISOString().slice(0, 10),
      '---',
      '',
      '# ' + page.title,
      '',
      '> ' + page.summary,
      '',
      '## 要点',
      ...(page.points.length ? page.points.map(p => '- ' + p) : ['- （无）']),
      '',
      '## 关联',
      ...(page.links.length ? page.links.map(l => '- [[' + l + ']]') : ['- （暂无）']),
      '',
    ].join('\n');
    await writeText(typeDir, slug, body);
    // 索引 + 日志（索引仍在 wiki 根目录）
    const pages = await readPages(wikiDir);
    const index = '# Wiki 索引\n\n' + pages.map(p => '- [[' + p.title + ']]（' + p.type + '）' + (p.summary ? ' — ' + p.summary : '')).join('\n') + '\n';
    await writeText(wikiDir, 'index.md', index);
    let log = '';
    try { log = await (await wikiDir.getFileHandle('log.md')).getFile().then(f => f.text()); } catch (_) { /* 首次没有 log */ }
    await writeText(wikiDir, 'log.md', log + '- ' + new Date().toLocaleString() + ' 消化 ' + name + ' → [[' + page.title + ']]\n');
    // 落盘独立知识图谱 html（自包含，双击可开）
    await writeText(wikiDir, '知识图谱.html', buildGraphHtml(pages));
    bubble('已消化成 Wiki' + note);
    if (state.graphOpen) refreshGraph();
    return page;
  }

  // ---- 吃 md：与 eat-drop.js 并存，只处理 .md，各做各的 ----
  window.addEventListener('drop', e => {
    if (!active() || !state.enabled) return;
    const files = [...(e.dataTransfer && e.dataTransfer.files || [])].filter(f => /\.md$/i.test(f.name));
    if (!files.length) return;
    files.forEach(async f => {
      try { await consume(f.name, await f.text()); }
      catch (err) { bubble('Wiki 写入失败'); console.warn('[wiki]', err); }
    });
  });

  // ---- 右击菜单：接入大模型 / 选择目录 / 开关 / 知识图谱 ----
  function injectStyle() {
    const st = document.createElement('style');
    st.textContent = [
      '#wiki-menu{position:fixed;display:none;z-index:20000;min-width:196px;padding:5px;',
      'background:#241c30;border:1px solid #8a55c4;border-radius:9px;color:#f4eefb;',
      'font:13px/1.5 "Microsoft YaHei",sans-serif;box-shadow:0 6px 22px rgba(0,0,0,.35)}',
      '#wiki-menu .item{padding:7px 11px;border-radius:6px;cursor:pointer}',
      '#wiki-menu .item:hover{background:#5b2f8c}',
      '#wiki-menu .sep{height:1px;background:#4a3a5e;margin:5px 3px;cursor:default}',
      '#wiki-menu .status{padding:5px 11px;color:#c9a6e8;font-size:12px;cursor:default}',
      '#wiki-modal{position:fixed;inset:0;display:none;z-index:20001;align-items:center;justify-content:center;background:rgba(0,0,0,.45)}',
      '#wiki-modal .box{width:400px;padding:18px;border-radius:12px;background:#241c30;color:#f4eefb;',
      'border:1px solid #8a55c4;font:13px/1.6 "Microsoft YaHei",sans-serif}',
      '#wiki-modal input{width:100%;box-sizing:border-box;margin:8px 0;padding:8px;border-radius:6px;',
      'border:1px solid #6a5385;background:#160f20;color:#fff}',
      '#wiki-modal button{padding:7px 14px;margin-right:8px;border:0;border-radius:6px;cursor:pointer;background:#6d2fb5;color:#fff}',
      '#wiki-graph{position:fixed;right:16px;top:16px;width:560px;height:560px;display:none;z-index:20002;',
      'background:rgba(24,18,32,.96);border:1px solid #8a55c4;border-radius:12px;color:#f4eefb;',
      'font:13px/1.5 "Microsoft YaHei",sans-serif;overflow:hidden}',
      '#wiki-graph .head{padding:8px 12px;border-bottom:1px solid #4a3a5e;display:flex;justify-content:space-between;align-items:center}',
      '#wiki-graph .head button{border:0;background:#5b2f8c;color:#fff;border-radius:5px;cursor:pointer;padding:3px 10px}',
      '#wiki-graph canvas{display:block;background:transparent}',
      '#wiki-graph .legend{padding:6px 12px;border-top:1px solid #4a3a5e;font-size:12px;color:#c9a6e8}',
      '#wiki-graph .legend i{display:inline-block;width:9px;height:9px;border-radius:50%;margin:0 4px 0 10px;vertical-align:-1px}',
      '#wiki-graph .preview{height:96px;overflow:auto;border-top:1px solid #4a3a5e;padding:8px 12px;white-space:pre-wrap;font-size:12px}',
    ].join('');
    document.head.appendChild(st);
  }
  let menu, modal;
  function buildMenu() {
    menu = document.createElement('div');
    menu.id = 'wiki-menu';
    document.body.appendChild(menu);
    function item(text, fn) {
      const d = document.createElement('div');
      d.className = 'item'; d.textContent = text; d.onclick = () => { menu.style.display = 'none'; fn(); };
      menu.appendChild(d);
    }
    function sep() { const d = document.createElement('div'); d.className = 'sep'; menu.appendChild(d); }
    item('接入大模型（DeepSeek Key）', openKeyModal);
    item('选择 Wiki 目录', pickDir);
    sep();
    item('Wiki 功能：' + (state.enabled ? '开（点此关闭）' : '关（点此开启）'), () => {
      state.enabled = !state.enabled;
      localStorage.setItem(ON_STORE, state.enabled ? '1' : '0');
      bubble(state.enabled ? 'Wiki 已启动' : 'Wiki 已暂停');
    });
    item('知识图谱', openGraph);
    sep();
    const s = document.createElement('div');
    s.className = 'status';
    s.textContent = 'Key ' + (state.key ? '✓' : '×') + '　目录 ' + (state.dirHandle ? '✓' : '×');
    menu.appendChild(s);
    if (!inTauri) {
      window.addEventListener('contextmenu', e => {
        if (!active()) return;
        e.preventDefault();
        s.textContent = 'Key ' + (state.key ? '✓' : '×') + '　目录 ' + (state.dirHandle ? '✓' : '×');
        menu.style.left = Math.min(e.clientX, innerWidth - 210) + 'px';
        menu.style.top = Math.min(e.clientY, innerHeight - 200) + 'px';
        menu.style.display = 'block';
      });
      document.addEventListener('mousedown', e => { if (!menu.contains(e.target)) menu.style.display = 'none'; });
    }
  }
  function openKeyModal() {
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'wiki-modal';
      modal.innerHTML = '<div class="box"><b>接入 DeepSeek</b><div>填入 API Key（只存本机浏览器，不上传）：</div>' +
        '<input id="wiki-key-input" type="password" placeholder="sk-..."><div>' +
        '<button id="wiki-key-save">保存并启动</button><button id="wiki-key-cancel">取消</button></div></div>';
      document.body.appendChild(modal);
      modal.querySelector('#wiki-key-cancel').onclick = () => { modal.style.display = 'none'; };
      modal.querySelector('#wiki-key-save').onclick = () => {
        state.key = modal.querySelector('#wiki-key-input').value.trim();
        localStorage.setItem(KEY_STORE, state.key);
        state.enabled = true;
        localStorage.setItem(ON_STORE, '1');
        modal.style.display = 'none';
        bubble('Wiki 已启动');
      };
    }
    modal.querySelector('#wiki-key-input').value = state.key;
    modal.style.display = 'flex';
  }
  async function pickDir() {
    if (inTauri) { bubble('请在托盘菜单→Wiki→设置中选目录'); return; }
    if (typeof window.showDirectoryPicker !== 'function') { bubble('请用 Chrome/Edge'); return; }
    try {
      const h = await window.showDirectoryPicker({ mode: 'readwrite' });
      state.dirHandle = h;
      await dbSet('dir', h);
      bubble('Wiki 目录已选');
    } catch (_) { /* 用户取消 */ }
  }

  // ---- 知识图谱：纯 canvas 力导向图，无外部依赖 ----
  let graph, graphRaf, graphNodes = [], graphEdges = [];
  function buildGraphPanel() {
    graph = document.createElement('div');
    graph.id = 'wiki-graph';
    graph.innerHTML = '<div class="head"><b>知识图谱</b><button id="wiki-graph-close">关闭</button></div>' +
      '<canvas width="558" height="380"></canvas><div class="legend" id="wiki-graph-legend"></div>' +
      '<div class="preview" id="wiki-graph-preview">点击节点查看页面</div>';
    document.body.appendChild(graph);
    graph.querySelector('#wiki-graph-close').onclick = closeGraph;
    const cv = graph.querySelector('canvas');
    cv.onclick = e => {
      const r = cv.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const hit = graphNodes.find(n => Math.hypot(n.x - x, n.y - y) < 18);
      graph.querySelector('#wiki-graph-preview').textContent = hit ? ('[' + hit.type + '] ' + hit.text.slice(0, 1200)) : '点击节点查看页面';
    };
  }
  async function refreshGraph() {
    if (!state.dirHandle) { graph.querySelector('#wiki-graph-preview').textContent = '请先选择 Wiki 目录'; return; }
    const pages = await readPages(await subDir(state.dirHandle, 'wiki'));
    // 已有页面标题 → 节点；[[链接]] → 边
    const byTitle = new Map();
    pages.forEach(p => byTitle.set(p.title, p.title));
    graphNodes = pages.map((p, i) => ({
      title: p.title, type: p.type, text: p.text,
      x: 260 + Math.cos(i * 1.7) * (60 + i * 8), y: 180 + Math.sin(i * 1.7) * (60 + i * 8),
      vx: 0, vy: 0,
    }));
    // 图例只列当前图谱里实际出现的类型
    const used = [...new Set(graphNodes.map(n => n.type))];
    graph.querySelector('#wiki-graph-legend').innerHTML = used.map(t =>
      '<span><i style="background:' + (TYPE_COLOR[t] || TYPE_COLOR.other) + '"></i>' + t + '</span>').join('');
    graphEdges = [];
    const idx = new Map(graphNodes.map((n, i) => [n.title, i]));
    pages.forEach(p => p.links.forEach(l => {
      const t = byTitle.get(l) || l;
      if (idx.has(p.title) && idx.has(t) && p.title !== t) graphEdges.push([idx.get(p.title), idx.get(t)]);
    }));
  }
  function drawGraph() {
    if (!state.graphOpen) return;
    const cv = graph.querySelector('canvas'), g = cv.getContext('2d');
    const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2;
    // 简易力导向：节点互斥 + 边弹簧 + 向心，迭代一次画一帧
    for (let i = 0; i < graphNodes.length; i++) {
      for (let j = i + 1; j < graphNodes.length; j++) {
        const a = graphNodes[i], b = graphNodes[j];
        let dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
        const f = 1400 / (d * d);
        a.vx -= dx / d * f; a.vy -= dy / d * f;
        b.vx += dx / d * f; b.vy += dy / d * f;
      }
    }
    graphEdges.forEach(([i, j]) => {
      const a = graphNodes[i], b = graphNodes[j];
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      const f = (d - 90) * 0.02;
      a.vx += dx / d * f; a.vy += dy / d * f;
      b.vx -= dx / d * f; b.vy -= dy / d * f;
    });
    graphNodes.forEach(n => {
      n.vx += (cx - n.x) * 0.002; n.vy += (cy - n.y) * 0.002;
      n.vx *= 0.86; n.vy *= 0.86;
      n.x += n.vx; n.y += n.vy;
    });
    g.clearRect(0, 0, W, H);
    g.strokeStyle = '#8a55c4'; g.lineWidth = 1;
    graphEdges.forEach(([i, j]) => {
      const a = graphNodes[i], b = graphNodes[j];
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    });
    graphNodes.forEach(n => {
      g.beginPath(); g.arc(n.x, n.y, 14, 0, Math.PI * 2);
      g.fillStyle = TYPE_COLOR[n.type] || TYPE_COLOR.other; g.fill();
      g.strokeStyle = '#201827'; g.stroke();
      g.fillStyle = '#f4eefb'; g.font = '12px "Microsoft YaHei",sans-serif';
      g.textAlign = 'center'; g.fillText(n.title.slice(0, 10), n.x, n.y + 28);
    });
    graphRaf = requestAnimationFrame(drawGraph);
  }
  function openGraph() {
    if (inTauri) {
      // 桌面版面板不能交互，直接让系统默认程序打开落盘的 html
      wikiIpc({ action: 'open', path: 'wiki/知识图谱.html' }).then(r => {
        if (!r || !r.ok) bubble((r && r.error) || '打开图谱失败');
      }).catch(() => bubble('打开图谱失败'));
      return;
    }
    if (!graph) buildGraphPanel();
    graph.style.display = 'block';
    state.graphOpen = true;
    refreshGraph();
    drawGraph();
  }
  function closeGraph() {
    graph.style.display = 'none';
    state.graphOpen = false;
    cancelAnimationFrame(graphRaf);
  }

  // ---- 初始化 ----
  injectStyle();
  buildMenu();
  if (!inTauri) restoreDir();

  // Rust 回调：设置窗口保存配置后 / 面板启动时推送开关与目录。
  // Tauri 下目录是相对根路径的字符串（'' 代表根），不是浏览器目录句柄。
  window.cat.wikiConfig = cfg => {
    if (!cfg) return;
    state.enabled = !!cfg.enabled;
    // Tauri 下 dirHandle 只是"根"的标记（'.'），绝对路径存在 Rust 端，不随消息传。
    state.dirHandle = cfg.root ? '.' : '';
    localStorage.setItem(ON_STORE, state.enabled ? '1' : '0');
  };
  window.cat.wikiEnabled = on => { state.enabled = !!on; };

  // dev 接口：不拖文件也能测（无头/控制台验证）
  if (K.dev) {
    window.cat.wikiStatus = () => ({ enabled: state.enabled, key: !!state.key, dir: !!state.dirHandle, nodes: graphNodes.length });
    window.cat.wikiFeedText = (text, name) => consume(name || 'dev-note.md', text);
    window.cat.wikiOpenGraph = openGraph;
    window.cat.wikiSetKey = k => { state.key = k; localStorage.setItem(KEY_STORE, k); };
    window.cat.wikiSetDir = h => { state.dirHandle = h; };   // dev：注入目录句柄（测试用）
  }
})();
