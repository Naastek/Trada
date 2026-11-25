(function () {
  const ROWS = [
    { code: 'ENT-0018', name: '华东乳业贸易有限公司', shortName: '华东乳业', usage: '外部往来主体', roles: ['客户'], group: '华东食品集团', taxId: '91310115MA1K38219X', status: '正常' },
    { code: 'ENT-0024', name: '恒丰冷链食品股份有限公司', shortName: '恒丰冷链', usage: '外部往来主体', roles: ['客户', '上游供应商'], group: '恒丰实业集团', taxId: '91320594MA1N90421B', status: '正常' },
    { code: 'ENT-0031', name: '瑞源国际供应链（上海）有限公司', shortName: '瑞源供应链', usage: '外部往来主体', roles: ['上游供应商'], group: '瑞源控股', taxId: '91310112MA1G62048E', status: '正常' },
    { code: 'ENT-0035', name: '金麦烘焙食品（杭州）有限公司', shortName: '金麦烘焙', usage: '外部往来主体', roles: ['客户'], group: '金麦食品集团', taxId: '91330108MA27Y5120K', status: '正常' },
    { code: 'ENT-0042', name: '中航冷链物流（天津）有限公司', shortName: '中航冷链', usage: '外部往来主体', roles: ['上游供应商'], group: '中航物流', taxId: '91120116MA06P3182N', status: '正常' },
    { code: 'ENT-0047', name: '悦享餐饮管理（南京）有限公司', shortName: '悦享餐饮', usage: '外部往来主体', roles: ['客户'], group: '悦享控股集团', taxId: '91320105MA1W89214L', status: '正常' },
    { code: 'ENT-0053', name: '新辰乳品进出口（青岛）有限公司', shortName: '新辰乳品', usage: '外部往来主体', roles: ['上游供应商', '客户'], group: '新辰国际', taxId: '91370211MA3Q51908U', status: '正常' },
  ];

  const navBtn = document.querySelector('.nav-item[data-view="entities"]');
  if (navBtn) {
    navBtn.classList.add('nav-item--active');
    navBtn.setAttribute('aria-current', 'page');
  }

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="workspace">
      <div class="folio-workspace-toolbar">
        <div class="toolbar-left">
          <div class="toolbar-title-inline">
            <span>往来主体</span>
            <span class="folio-live-pill">
              <span class="folio-live-pill__dot" aria-hidden="true"></span>
              Folio 原生视图直融 · 单一数据源
            </span>
          </div>
          <span class="sync-readout">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
            飞书主档同步 17:12
          </span>
        </div>
        <div class="toolbar-right">
          <button type="button" class="btn">刷新</button>
          <button type="button" class="btn btn--primary">+ 新增主体</button>
        </div>
      </div>

      <div class="filter-bar">
        <div class="filter-bar__left">
          <div class="search-box">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input type="search" class="search-input" placeholder="搜索编号、名称或简称…" />
          </div>
          <select class="select-control" aria-label="资料状态">
            <option selected>状态：正常</option>
            <option>状态：归档</option>
            <option>状态：全部</option>
          </select>
          <span class="preset-filter-chip">预筛选：往来角色 = 客户 / 上游供应商</span>
        </div>
        <div class="filter-bar__right">共 ${ROWS.length} 条记录 · 点击任意行弹出 Folio 原生编辑弹窗（实时写主库）</div>
      </div>

      <div class="folio-table-wrap">
        <table class="folio-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>全名</th>
              <th>简称</th>
              <th>主体用途</th>
              <th>往来角色</th>
              <th>所属集团</th>
              <th>税号</th>
              <th>资料状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${ROWS.map((r) => `
              <tr>
                <td class="col-code">${r.code}</td>
                <td class="col-name">${r.name}</td>
                <td>${r.shortName}</td>
                <td>${r.usage}</td>
                <td><span class="chip-list">${r.roles.map((role) => `<span class="chip chip--brand">${role}</span>`).join('')}</span></td>
                <td><span class="folio-link">${r.group}</span></td>
                <td class="col-code">${r.taxId}</td>
                <td><span class="chip chip--ok">${r.status}</span></td>
                <td><button type="button" class="text-action">编辑</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        <div class="table-footer-bar">
          <span>直接复用 Folio 原生表格组件（frontend/integrations/folioCatalog） · 零 iframe / 零影子表</span>
          <span>首列「编号」冻结 · 制单台下拉实时读取同一份 Folio 数据</span>
        </div>
      </div>

      <div class="fusion-callout-strip">
        <div class="fusion-callout">
          <strong>1. 全局唯一左侧托盘（无双侧栏）</strong>
          <span>仅保留 FormDesk 单一 AppShell 侧栏：顶部「制单台」，中部直通 Folio 的 5 项共同资料，底部「签章 / 权限与偏好」。</span>
        </div>
        <div class="fusion-callout">
          <strong>2. 右侧原生平铺（无画中画）</strong>
          <span>通过共享前端集成模块挂载去壳后的 Folio 原生表格与全局 Modal，编辑弹窗居中覆盖整屏，无嵌套边框与双滚动条。</span>
        </div>
        <div class="fusion-callout">
          <strong>3. 退役本地影子表（彻底消灭同步 bug）</strong>
          <span>读写全部直连 Folio 主库；签章、客户权限、抬头/产品偏好仅以 Folio 稳定 UUID 归口，历史导出快照保持只读兼容。</span>
        </div>
      </div>
    </div>
  `;
})();
