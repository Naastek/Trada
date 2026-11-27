const APPS = [
  { key: 'trada', name: 'Trada', zh: '总工作区', metaphor: '建筑拱心石 T 徽标（总入口主锚点）', issue: '现状为纯平 T，且与 Calculator 撞标' },
  { key: 'passauth', name: 'PassAuth', zh: '账号中心', metaphor: '对称盾牌 + 钥匙孔（身份与授权中心）', issue: '现状为纯字母 P' },
  { key: 'formdesk', name: 'FormDesk', zh: '制单', metaphor: '折角外贸单据 + 结构表单栏', issue: '现状为纯字母 F' },
  { key: 'stoka', name: 'Stoka', zh: '计划', metaphor: '三段错落甘特排产/备货节律条', issue: '现状三横条偏平，缺色相区分' },
  { key: 'seal', name: 'Seal', zh: '用印归档', metaphor: '双环印章 + 印纽顶冠（归档印记）', issue: '现状为纯字母 S' },
  { key: 'expenses', name: 'Expenses', zh: '费用报销', metaphor: '齿边报销凭单 + 金额高亮条', issue: '现状细线框 16px 偏糊' },
  { key: 'richer', name: 'Richer', zh: '管理会计', metaphor: '递增财务账簿柱图 + 基准横线', issue: '现状为纯字母 R' },
  { key: 'calculator', name: 'Calculator', zh: '盈利测算', metaphor: '2×2 四则运算键（+ − × = 高亮）', issue: '现状与 Trada 完全撞标（同为 T）' },
  { key: 'folio', name: 'Folio', zh: '资料中心', metaphor: '带索引耳的归档文件夹 + 分类标条', issue: '现状细线双页 16px 细节粘连' },
  { key: 'buttercheck', name: 'Buttercheck', zh: '为了黄油！', metaphor: '切角黄油方砖 + 醒目核验对勾', issue: '现状为白块细绿勾，辨识偏冷' },
  { key: 'label', name: 'Label', zh: '样品标签', metaphor: '45° 斜角样品吊牌 + 穿孔 + 色带', issue: '现状细线轮廓 16px 过轻' },
  { key: 'pacta', name: 'Pacta', zh: '合同履约', metaphor: '双菱互锁契约带（履约协同）', issue: '现状细线文件加勾，易与 FormDesk 混淆' },
];

const SCHEMES = {
  'scheme-a': {
    id: 'scheme-a',
    shortName: '方案 A · 森林色标',
    badge: '推荐',
    desc: '以 Trada 标志性深森绿为总标锚点，为 11 款子软件配对 11 组低饱和矿物/植物深色底块 + 暖纸白图形 + 提亮焦点色。16px 标签栏与 12 枚桌面图标区分度最高。',
  },
  'scheme-b': {
    id: 'scheme-b',
    shortName: '方案 B · 温润纸面印章',
    badge: '最贴合纸面 UI',
    desc: '总标保留深森绿压阵，11 款子软件采用 Trada 标志性的暖纸浅底（#faf7f0）+ 细边框 + 领域深墨与印章色，深色浏览器标签栏下反差极高、辨识清透。',
  },
  'scheme-c': {
    id: 'scheme-c',
    shortName: '方案 C · 深岩双色徽章',
    badge: '最强家族统一感',
    desc: '全系 12 枚统一深岩森绿底座，以亮白主体 + 12 色高对比语义焦点色与左上角微色点区分模块，手机桌面整齐克制如专业套件。',
  },
};

const state = {
  scheme: 'scheme-a',
  browserTheme: 'light',
  faviconSize: '16',
  wallpaper: 'sand',
  selectedApp: 'calculator',
};

function faviconPath(scheme, key) {
  if (scheme === 'current') return `assets/current/${key}.svg`;
  return `assets/${scheme}/favicon/${key}.svg`;
}

function pwaPath(scheme, key) {
  if (scheme === 'current') return 'assets/current/install-192.png';
  return `assets/${scheme}/pwa/${key}.svg`;
}

function activeVisualScheme() {
  return state.scheme === 'compare' ? 'scheme-a' : state.scheme;
}

function updateLiveFavicon(scheme, key) {
  const link = document.getElementById('live-favicon');
  const mark = document.getElementById('header-mark');
  const src = faviconPath(scheme, key);
  if (link) link.href = src;
  if (mark) mark.src = faviconPath(scheme, 'trada');
}

function renderSummary() {
  const container = document.getElementById('scheme-summary');
  container.innerHTML = Object.values(SCHEMES)
    .map((sc) => {
      const active = state.scheme === sc.id ? 'is-active' : '';
      const strip = APPS.map(
        (app) => `<img src="${faviconPath(sc.id, app.key)}" alt="${app.name}" title="${app.name} · ${app.zh}" />`
      ).join('');
      return `
        <article class="summary-card ${active}" data-pick-scheme="${sc.id}">
          <div class="summary-card-head">
            <h3>${sc.shortName}</h3>
            <span class="badge ${sc.id === 'scheme-a' ? 'badge-brand' : 'badge-muted'}">${sc.badge}</span>
          </div>
          <p>${sc.desc}</p>
          <div class="summary-strip">${strip}</div>
        </article>
      `;
    })
    .join('');

  container.querySelectorAll('[data-pick-scheme]').forEach((el) => {
    el.addEventListener('click', () => {
      setScheme(el.getAttribute('data-pick-scheme'));
    });
  });
}

function renderBrowserBars() {
  const visual = activeVisualScheme();
  const themeClass = state.browserTheme === 'dark' ? 'theme-dark' : 'theme-light';
  const sizeClass = state.faviconSize === '32' ? 'size-32' : 'size-16';

  const oldEl = document.getElementById('browser-old');
  const newEl = document.getElementById('browser-new');
  const badgeEl = document.getElementById('browser-new-badge');

  oldEl.className = `browser-chrome ${themeClass}`;
  newEl.className = `browser-chrome ${themeClass}`;
  badgeEl.textContent = SCHEMES[visual].shortName;

  const makeTabs = (scheme) =>
    `<div class="tab-strip">${APPS.map((app) => {
      const selected = app.key === state.selectedApp ? 'is-selected' : '';
      return `
        <button type="button" class="browser-tab ${sizeClass} ${selected}" data-inspect="${app.key}" data-preview-scheme="${scheme}" title="${app.name}（${app.zh}）">
          <img src="${faviconPath(scheme, app.key)}" alt="${app.name}" />
          <span class="tab-title">${app.name}</span>
        </button>
      `;
    }).join('')}</div>`;

  oldEl.innerHTML = makeTabs('current');
  newEl.innerHTML = makeTabs(visual);

  [oldEl, newEl].forEach((bar) => {
    bar.querySelectorAll('[data-inspect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-inspect');
        const sc = btn.getAttribute('data-preview-scheme');
        state.selectedApp = key;
        if (sc && sc !== 'current') updateLiveFavicon(sc, key);
        renderAll();
      });
    });
  });
}

function renderPwaGrids() {
  const visual = activeVisualScheme();
  const wpClass = state.wallpaper === 'dark' ? 'wallpaper-dark' : 'wallpaper-sand';

  const iosGrid = document.getElementById('pwa-ios-grid');
  const androidGrid = document.getElementById('pwa-android-grid');
  iosGrid.className = `home-screen ${wpClass}`;
  androidGrid.className = `home-screen ${wpClass}`;

  const renderTiles = (shapeClass) =>
    APPS.map(
      (app) => `
      <button type="button" class="app-tile" data-inspect="${app.key}" title="${app.name} · ${app.zh}">
        <span class="pwa-icon-frame ${shapeClass}">
          <img src="${pwaPath(visual, app.key)}" alt="${app.name} PWA icon" />
          <span class="safezone-ring" aria-hidden="true"></span>
        </span>
        <span class="app-tile-label">${app.name}</span>
      </button>
    `
    ).join('');

  iosGrid.innerHTML = renderTiles('shape-ios');
  androidGrid.innerHTML = renderTiles('shape-android');

  [iosGrid, androidGrid].forEach((grid) => {
    grid.querySelectorAll('[data-inspect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedApp = btn.getAttribute('data-inspect');
        renderAll();
      });
    });
  });

  const oldStrip = document.getElementById('pwa-old-icons');
  oldStrip.innerHTML = APPS.slice(0, 6)
    .map(
      (app) => `
      <div class="pwa-old-item">
        <img src="assets/current/install-192.png" alt="旧通用 PWA 图标" />
        <span>${app.name}</span>
      </div>
    `
    )
    .join('');
}

function renderMatrix() {
  const container = document.getElementById('matrix-container');
  const titleEl = document.getElementById('matrix-title');

  if (state.scheme === 'compare') {
    titleEl.textContent = '3. 全系 12 枚 Logo 三方案横向对照表（旧标 vs A / B / C）';
    container.innerHTML = `
      <div class="compare-table-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th>软件</th>
              <th>图形隐喻</th>
              <th>现状旧标</th>
              <th>方案 A · 森林色标</th>
              <th>方案 B · 温润纸面印章</th>
              <th>方案 C · 深岩双色徽章</th>
            </tr>
          </thead>
          <tbody>
            ${APPS.map(
              (app) => `
              <tr data-inspect="${app.key}" style="cursor:pointer;">
                <td><strong>${app.name}</strong><br/><span class="logo-card-zh">${app.zh}</span></td>
                <td>${app.metaphor}<br/><span class="meta">${app.issue}</span></td>
                <td>
                  <div class="compare-cell-icons">
                    <img class="fav" src="${faviconPath('current', app.key)}" alt="${app.name} 旧标" />
                  </div>
                </td>
                ${['scheme-a', 'scheme-b', 'scheme-c']
                  .map(
                    (sc) => `
                  <td>
                    <div class="compare-cell-icons">
                      <img class="fav" src="${faviconPath(sc, app.key)}" alt="${app.name} ${sc} favicon" title="32px 小标" />
                      <img class="pwa" src="${pwaPath(sc, app.key)}" alt="${app.name} ${sc} pwa" title="512px PWA" />
                    </div>
                  </td>
                `
                  )
                  .join('')}
              </tr>
            `
            ).join('')}
          </tbody>
        </table>
      </div>
    `;
  } else {
    const visual = activeVisualScheme();
    titleEl.textContent = `3. 全系 12 枚 Logo 逐一对照（旧标 vs ${SCHEMES[visual].shortName}）`;
    container.innerHTML = `
      <div class="matrix-grid">
        ${APPS.map((app) => {
          const selected = app.key === state.selectedApp ? 'is-selected' : '';
          return `
            <article class="logo-card ${selected}" data-inspect="${app.key}">
              <div class="logo-card-head">
                <span class="logo-card-title">${app.name}</span>
                <span class="logo-card-zh">${app.zh}</span>
              </div>
              <div class="logo-card-row">
                <div class="logo-pair">
                  <div class="icon-slot">
                    <img class="icon-old" src="${faviconPath('current', app.key)}" alt="${app.name} 旧标" />
                    <span>旧标</span>
                  </div>
                  <div class="icon-slot">
                    <img class="icon-fav-16" src="${faviconPath(visual, app.key)}" alt="${app.name} 16px" />
                    <span>16px</span>
                  </div>
                  <div class="icon-slot">
                    <img class="icon-fav-32" src="${faviconPath(visual, app.key)}" alt="${app.name} 32px" />
                    <span>小标</span>
                  </div>
                </div>
                <div class="icon-slot">
                  <img class="icon-pwa-48" src="${pwaPath(visual, app.key)}" alt="${app.name} PWA" />
                  <span>PWA 512</span>
                </div>
              </div>
              <p class="logo-metaphor">${app.metaphor}</p>
            </article>
          `;
        }).join('')}
      </div>
    `;
  }

  container.querySelectorAll('[data-inspect]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedApp = el.getAttribute('data-inspect');
      renderAll();
    });
  });
}

function renderInspector() {
  const app = APPS.find((a) => a.key === state.selectedApp) || APPS[0];
  const el = document.getElementById('inspector-content');
  el.innerHTML = `
    <div class="inspector-meta">
      <strong>焦点检视：${app.name}（${app.zh}）</strong>
      <span>${app.metaphor} · ${app.issue}</span>
    </div>
    <div class="inspector-samples">
      <div class="inspector-group">
        <small>旧标</small>
        <img src="${faviconPath('current', app.key)}" width="24" height="24" style="border-radius:5px" alt="旧标" />
      </div>
      ${['scheme-a', 'scheme-b', 'scheme-c']
        .map(
          (sc, idx) => `
        <div class="inspector-group">
          <small>方案 ${['A', 'B', 'C'][idx]}</small>
          <img src="${faviconPath(sc, app.key)}" width="16" height="16" style="border-radius:3px" alt="16px" />
          <img src="${faviconPath(sc, app.key)}" width="28" height="28" style="border-radius:6px" alt="28px" />
          <img src="${pwaPath(sc, app.key)}" width="36" height="36" style="border-radius:8px" alt="PWA" />
        </div>
      `
        )
        .join('')}
    </div>
  `;
}

function setScheme(next) {
  state.scheme = next;
  document.querySelectorAll('.scheme-switcher .pill').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-scheme') === next);
  });
  updateLiveFavicon(activeVisualScheme(), 'trada');
  renderAll();
}

function renderAll() {
  renderSummary();
  renderBrowserBars();
  renderPwaGrids();
  renderMatrix();
  renderInspector();
}

// Bind controls
document.querySelectorAll('.scheme-switcher .pill').forEach((btn) => {
  btn.addEventListener('click', () => setScheme(btn.getAttribute('data-scheme')));
});

document.querySelectorAll('[data-browser-theme]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.browserTheme = btn.getAttribute('data-browser-theme');
    document.querySelectorAll('[data-browser-theme]').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderBrowserBars();
  });
});

document.querySelectorAll('[data-favicon-size]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.faviconSize = btn.getAttribute('data-favicon-size');
    document.querySelectorAll('[data-favicon-size]').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderBrowserBars();
  });
});

document.querySelectorAll('[data-wallpaper]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.wallpaper = btn.getAttribute('data-wallpaper');
    document.querySelectorAll('[data-wallpaper]').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderPwaGrids();
  });
});

document.getElementById('toggle-safezone').addEventListener('change', (e) => {
  document.body.classList.toggle('show-safezone', e.target.checked);
});

renderAll();
