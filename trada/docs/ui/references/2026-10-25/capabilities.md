> 这是首轮能力盘点快照。采用状态未经过同任务验收，不能把“已有”“优先复用”当作当前实现更优的证明。实施取舍见[融合计划](../../plans/2026-10-25-design-system-synthesis.md)。

# Arc UI 299 项公开能力清单

日期：2026 年 10 月 25 日。以下为目录盘点和研究初筛，未实施，也未逐项运行验收。完整建议见 [研究报告](arc-study.md)。

中文建议按任务与类别归纳；每项官方文档均已归档。Pro 文档公开不代表取得 Pro 源码。

| 项目 | 类型 | 许可层级 | 类别 | 研究建议 | 适用位置与条件 |
| --- | --- | --- | --- | --- | --- |
| [Button](https://uiarc.dev/components/button) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Action swap](https://uiarc.dev/components/action-swap) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Action button](https://uiarc.dev/components/action-button) | component | free | Actions | 优先对照 | 全部相关 App：参考原位保存反馈，业务成功由后端确认 |
| [Split button](https://uiarc.dev/components/split-button) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Button group](https://uiarc.dev/components/button-group) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Floating button group](https://uiarc.dev/components/floating-button-group) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Expanding button group](https://uiarc.dev/components/expanding-button-group) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Dropdown menu](https://uiarc.dev/components/dropdown-menu) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Context menu](https://uiarc.dev/components/context-menu) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Copy button](https://uiarc.dev/components/copy-button) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Drawer](https://uiarc.dev/components/drawer) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Theme switcher](https://uiarc.dev/components/theme-switch) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Eclipse](https://uiarc.dev/components/theme-switch-eclipse) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Split](https://uiarc.dev/components/theme-switch-split) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Rise](https://uiarc.dev/components/theme-switch-rise) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Avatar](https://uiarc.dev/components/avatar) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Avatar group](https://uiarc.dev/components/avatar-group) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Input](https://uiarc.dev/components/input) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Textarea](https://uiarc.dev/components/textarea) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Select](https://uiarc.dev/components/select) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Combobox](https://uiarc.dev/components/combobox) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Checkbox](https://uiarc.dev/components/checkbox) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Switch](https://uiarc.dev/components/switch) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Multi-select](https://uiarc.dev/components/multi-select) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Number field](https://uiarc.dev/components/number-field) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Password field](https://uiarc.dev/components/password-field) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Search field](https://uiarc.dev/components/search-field) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Tag input](https://uiarc.dev/components/tag-input) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [File dropzone](https://uiarc.dev/components/file-dropzone) | component | free | Inputs | 优先对照 | Expenses；Seal；Buttercheck：参考文件状态；继续使用共享上传控件 |
| [Radio group](https://uiarc.dev/components/radio-group) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Segmented control](https://uiarc.dev/components/segmented-control) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Calendar](https://uiarc.dev/components/calendar) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Date picker](https://uiarc.dev/components/date-picker) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Time picker](https://uiarc.dev/components/time-picker) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Accordion](https://uiarc.dev/components/accordion) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Dialog](https://uiarc.dev/components/dialog) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Popover](https://uiarc.dev/components/popover) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Tooltip](https://uiarc.dev/components/tooltip) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Tabs](https://uiarc.dev/components/tabs) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Expandable card](https://uiarc.dev/components/expandable-card) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Breadcrumb](https://uiarc.dev/components/breadcrumb) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Alert](https://uiarc.dev/components/alert) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Toast](https://uiarc.dev/components/toast) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Rating](https://uiarc.dev/components/rating) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Progress](https://uiarc.dev/components/progress) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Skeleton](https://uiarc.dev/components/skeleton) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Badge](https://uiarc.dev/components/badge) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Card](https://uiarc.dev/components/card) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Metric card](https://uiarc.dev/components/metric-card) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Empty state](https://uiarc.dev/components/empty-state) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Tree view](https://uiarc.dev/components/tree-view) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Pagination](https://uiarc.dev/components/pagination) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Filter toolbar](https://uiarc.dev/components/filter-toolbar) | component | free | Data | 优先试点 | Folio；Seal；Richer：在现有表单旁披露已应用条件，保留 URL 与服务端筛选 |
| [Sortable data table](https://uiarc.dev/components/sortable-data-table) | component | free | Data | 仅参考交互 | 各 App 清单：不整表替换：客户端排序、非虚拟化和移动布局存在差异 |
| [Sparkline](https://uiarc.dev/components/sparkline) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Gauge](https://uiarc.dev/components/gauge) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Animated counter](https://uiarc.dev/components/animated-counter) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Code block](https://uiarc.dev/components/code-block) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Reorderable list](https://uiarc.dev/components/reorderable-list) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Text reveal](https://uiarc.dev/components/text-reveal) | component | free | Text | 保留现有实现 | 现有加载状态：不增加业务正文装饰动画 |
| [In-view title](https://uiarc.dev/components/in-view-title) | component | free | Text | 保留现有实现 | 现有加载状态：不增加业务正文装饰动画 |
| [Text morph](https://uiarc.dev/components/text-morph) | component | free | Text | 保留现有实现 | 现有加载状态：不增加业务正文装饰动画 |
| [Text shimmer](https://uiarc.dev/components/text-shimmer) | component | free | Text | 保留现有实现 | 现有加载状态：不增加业务正文装饰动画 |
| [Hold to confirm](https://uiarc.dev/components/hold-to-confirm) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Swipe actions](https://uiarc.dev/components/swipe-actions) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Reactions](https://uiarc.dev/components/reactions) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Slider](https://uiarc.dev/components/slider) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Elastic slider](https://uiarc.dev/components/elastic-slider) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Range histogram slider](https://uiarc.dev/components/range-histogram-slider) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Ruler slider](https://uiarc.dev/components/ruler-slider) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Inline edit](https://uiarc.dev/components/inline-edit) | component | free | Inputs | 有限适用 | Folio；Calculator：仅评估单独保存的低影响字段，不能推广至财务或权限 |
| [Expanding search](https://uiarc.dev/components/expanding-search) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Chip group](https://uiarc.dev/components/chip-group) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Password strength](https://uiarc.dev/components/password-strength) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Bottom sheet](https://uiarc.dev/components/bottom-sheet) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Hover card](https://uiarc.dev/components/hover-card) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Resizable panels](https://uiarc.dev/components/resizable-panels) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Toast stack](https://uiarc.dev/components/toast-stack) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Usage meter](https://uiarc.dev/components/usage-meter) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Onboarding checklist](https://uiarc.dev/components/onboarding-checklist) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Image compare](https://uiarc.dev/components/image-compare) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Carousel](https://uiarc.dev/components/carousel) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Card stack](https://uiarc.dev/components/card-stack) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Morph nav](https://uiarc.dev/components/morph-nav) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Dock](https://uiarc.dev/components/dock) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Wallet stack](https://uiarc.dev/components/wallet-stack) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Liquid tab bar](https://uiarc.dev/components/liquid-tab-bar) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Now playing](https://uiarc.dev/components/now-playing) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Photo grid](https://uiarc.dev/components/photo-grid) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Control center](https://uiarc.dev/components/control-center) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Cover flow](https://uiarc.dev/components/cover-flow) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Activity rings](https://uiarc.dev/components/activity-rings) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Bar chart](https://uiarc.dev/components/bar-chart) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Activity heatmap](https://uiarc.dev/components/activity-heatmap) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Timeline](https://uiarc.dev/components/timeline) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Stretch refresh](https://uiarc.dev/components/stretch-refresh) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Orbit menu](https://uiarc.dev/components/orbit-menu) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Time dial](https://uiarc.dev/components/time-dial) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Booking pill](https://uiarc.dev/components/booking-pill) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Voice recorder](https://uiarc.dev/components/voice-recorder) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [User menu](https://uiarc.dev/components/user-menu) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Data grid](https://uiarc.dev/components/data-grid) | component | pro | Data | 暂缓整体接入 | Stoka；Richer（须另立需求）：表格编辑影响验证、权限、锁账与持久化，需要独立评估 |
| [Lightbox gallery](https://uiarc.dev/components/lightbox-gallery) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Stepper](https://uiarc.dev/components/stepper) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Morph loader](https://uiarc.dev/components/morph-loader) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Voice orb](https://uiarc.dev/components/voice-orb) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Signature pad](https://uiarc.dev/components/signature-pad) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Icon morph](https://uiarc.dev/components/icon-morph) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Date range picker](https://uiarc.dev/components/date-range-picker) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Color picker](https://uiarc.dev/components/color-picker) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Morph select](https://uiarc.dev/components/morph-select) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Action morph](https://uiarc.dev/components/action-morph) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Share sheet](https://uiarc.dev/components/share-sheet) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Line chart](https://uiarc.dev/components/line-chart) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Donut chart](https://uiarc.dev/components/donut-chart) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Streamgraph](https://uiarc.dev/components/streamgraph) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Brush chart](https://uiarc.dev/components/brush-chart) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Race bar chart](https://uiarc.dev/components/race-bar-chart) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Ridgeline](https://uiarc.dev/components/ridgeline) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Treemap](https://uiarc.dev/components/treemap) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Sunburst](https://uiarc.dev/components/sunburst) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Sankey flow](https://uiarc.dev/components/sankey-flow) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Waffle chart](https://uiarc.dev/components/waffle-chart) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Funnel chart](https://uiarc.dev/components/funnel-chart) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Radar chart](https://uiarc.dev/components/radar-chart) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Realtime stream](https://uiarc.dev/components/realtime-stream) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Slope chart](https://uiarc.dev/components/slope-chart) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Countdown](https://uiarc.dev/components/countdown) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Cookie consent](https://uiarc.dev/components/cookie-consent) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Announcement bar](https://uiarc.dev/components/announcement-bar) | component | free | Feedback | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [JSON viewer](https://uiarc.dev/components/json-viewer) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Scrub input](https://uiarc.dev/components/scrub-input) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Product gallery](https://uiarc.dev/components/product-gallery) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Tree table](https://uiarc.dev/components/tree-table) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Sheet stack](https://uiarc.dev/components/sheet-stack) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Phone input](https://uiarc.dev/components/phone-input) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Money input](https://uiarc.dev/components/money-input) | component | free | Inputs | 仅参考输入提示 | Expenses；Calculator；Richer：核对各自数值单位与精度，不能统一替换业务金额模型 |
| [Shortcut recorder](https://uiarc.dev/components/shortcut-recorder) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Confirm morph](https://uiarc.dev/components/confirm-morph) | component | free | Actions | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Mention input](https://uiarc.dev/components/mention-input) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Chat thread](https://uiarc.dev/components/chat-thread) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Rich text editor](https://uiarc.dev/components/rich-text-editor) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Billing toggle](https://uiarc.dev/components/billing-toggle) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Scroll area](https://uiarc.dev/components/scroll-area) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Radio cards](https://uiarc.dev/components/radio-cards) | component | free | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Comment thread](https://uiarc.dev/components/comment-thread) | component | free | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Dot grid](https://uiarc.dev/components/dot-grid) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Holo card](https://uiarc.dev/components/holo-card) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Keycap keyboard](https://uiarc.dev/components/keycap-keyboard) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Slot text](https://uiarc.dev/components/slot-text) | component | free | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Sticker peel](https://uiarc.dev/components/sticker-peel) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Page curl](https://uiarc.dev/components/page-curl) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Black hole](https://uiarc.dev/components/black-hole) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Ink fluid](https://uiarc.dev/components/ink-fluid) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Glass menu](https://uiarc.dev/components/glass-menu) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Glass segmented](https://uiarc.dev/components/glass-segmented) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Glass card](https://uiarc.dev/components/glass-card) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Glass tab bar](https://uiarc.dev/components/glass-tabbar) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Card to article](https://uiarc.dev/components/card-to-article) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Skeleton morph](https://uiarc.dev/components/skeleton-morph) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Orbit logos](https://uiarc.dev/components/orbit-logos) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Sand text](https://uiarc.dev/components/sand-text) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Gravity well](https://uiarc.dev/components/gravity-well) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Data flow](https://uiarc.dev/components/data-flow) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Payment flow](https://uiarc.dev/components/payment-flow) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Date reel](https://uiarc.dev/components/date-reel) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Multi-region failover](https://uiarc.dev/components/multi-region-failover) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Vector search](https://uiarc.dev/components/vector-search) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Agent timeline](https://uiarc.dev/components/agent-timeline) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Typewriter terminal](https://uiarc.dev/components/typewriter-terminal) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Context window](https://uiarc.dev/components/context-window) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Agent loop](https://uiarc.dev/components/agent-loop) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Mixture of experts](https://uiarc.dev/components/mixture-of-experts) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Speculative decoding](https://uiarc.dev/components/speculative-decoding) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Agent status](https://uiarc.dev/components/agent-status) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Tool call](https://uiarc.dev/components/tool-call) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Agent plan](https://uiarc.dev/components/agent-plan) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Prompt cache](https://uiarc.dev/components/prompt-cache) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Reasoning tree](https://uiarc.dev/components/reasoning-tree) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Link unfurl](https://uiarc.dev/components/link-unfurl) | component | pro | Special | 暂不引入 | 特殊工作区确有需求时：多数为视觉或机制演示，不增加到高频业务界面 |
| [Mega menu morph](https://uiarc.dev/components/mega-menu-morph) | component | pro | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Presence stack](https://uiarc.dev/components/presence-stack) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Share access](https://uiarc.dev/components/share-access) | component | pro | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Split bar](https://uiarc.dev/components/split-bar) | component | pro | Data | 按需对照 | 相关清单和分析页：保留原业务口径、服务端数据范围与精确表格 |
| [Avatar upload](https://uiarc.dev/components/avatar-upload) | component | pro | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Expandable text](https://uiarc.dev/components/expandable-text) | component | free | Disclosure | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Emoji picker](https://uiarc.dev/components/emoji-picker) | component | pro | Inputs | 对照已有共享组件 | 相关 App 的现有调用方：参考可达性和状态细节，优先复用 @trada/ui |
| [Release readiness](https://uiarc.dev/components/blocks/release-readiness) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Sign up form](https://uiarc.dev/components/blocks/signup-form) | block | free | Blocks | 保留现有实现 | PassAuth：认证方式、会话与改密门禁继续沿用现有体系 |
| [Wallet card](https://uiarc.dev/components/blocks/wallet-card) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Logo marquee](https://uiarc.dev/components/blocks/logo-marquee) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Team directory](https://uiarc.dev/components/blocks/team-directory) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Project board](https://uiarc.dev/components/blocks/project-board) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Invoice studio](https://uiarc.dev/components/blocks/invoice-studio) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Plan comparison](https://uiarc.dev/components/blocks/plan-comparison) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Availability picker](https://uiarc.dev/components/blocks/availability-picker) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Metrics dashboard](https://uiarc.dev/components/blocks/metrics-dashboard) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Media player](https://uiarc.dev/components/blocks/media-player) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Support conversation](https://uiarc.dev/components/blocks/support-conversation) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Inbox triage](https://uiarc.dev/components/blocks/inbox-triage) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Command palette](https://uiarc.dev/components/blocks/command-palette) | block | free | Blocks | 后续评估 | 有权访问的应用导航：可选快捷入口，先只做页面跳转，保留正常导航 |
| [Notification center](https://uiarc.dev/components/blocks/notification-center) | block | free | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Selection toolbar](https://uiarc.dev/components/blocks/selection-toolbar) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [File upload](https://uiarc.dev/components/blocks/file-upload) | block | free | Blocks | 优先对照 | Expenses；Seal；Buttercheck：对照逐文件状态、重试与取消语义，复用 FileInput |
| [OTP input](https://uiarc.dev/components/blocks/otp-input) | block | free | Blocks | 保留现有实现 | PassAuth：认证方式、会话与改密门禁继续沿用现有体系 |
| [Multi-step form](https://uiarc.dev/components/blocks/multi-step-form) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Team showcase](https://uiarc.dev/components/blocks/team-showcase) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Studio perspectives](https://uiarc.dev/components/blocks/testimonial-stage) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Changelog feed](https://uiarc.dev/components/blocks/changelog-feed) | block | free | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Usage pricing](https://uiarc.dev/components/blocks/usage-pricing) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Delivery tracker](https://uiarc.dev/components/blocks/delivery-tracker) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [AI composer](https://uiarc.dev/components/blocks/ai-composer) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Sign in](https://uiarc.dev/components/blocks/sign-in) | block | free | Blocks | 保留现有实现 | PassAuth：认证方式、会话与改密门禁继续沿用现有体系 |
| [Workspace sidebar](https://uiarc.dev/components/blocks/workspace-sidebar) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Settings page](https://uiarc.dev/components/blocks/settings-page) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Sidebar rail](https://uiarc.dev/components/blocks/sidebar-rail) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Onboarding illustration](https://uiarc.dev/components/blocks/onboarding-illustration) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Docs sidebar](https://uiarc.dev/components/blocks/docs-sidebar) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Integrations](https://uiarc.dev/components/blocks/integrations) | block | pro | Blocks | 后续评估 | PassAuth 的既有飞书入口：参考连接状态；不增加分散配置页或模拟成功 |
| [Billing overview](https://uiarc.dev/components/blocks/billing-overview) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [API keys](https://uiarc.dev/components/blocks/api-keys) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Inbox sidebar](https://uiarc.dev/components/blocks/inbox-sidebar) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Team members](https://uiarc.dev/components/blocks/team-members) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Page header](https://uiarc.dev/components/blocks/page-header) | block | free | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Revenue explorer](https://uiarc.dev/components/blocks/revenue-explorer) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Journey flow](https://uiarc.dev/components/blocks/journey-flow) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Empty states](https://uiarc.dev/components/blocks/empty-states) | block | free | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Centered login](https://uiarc.dev/components/blocks/login-centered) | block | free | Blocks | 保留现有实现 | PassAuth：认证方式、会话与改密门禁继续沿用现有体系 |
| [Immersive login](https://uiarc.dev/components/blocks/login-immersive) | block | pro | Blocks | 保留现有实现 | PassAuth：认证方式、会话与改密门禁继续沿用现有体系 |
| [Security settings](https://uiarc.dev/components/blocks/security-settings) | block | pro | Blocks | 保留现有实现 | PassAuth：认证方式、会话与改密门禁继续沿用现有体系 |
| [Cancel flow](https://uiarc.dev/components/blocks/cancel-flow) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Login split](https://uiarc.dev/components/blocks/login-split) | block | pro | Blocks | 保留现有实现 | PassAuth：认证方式、会话与改密门禁继续沿用现有体系 |
| [Cohort retention](https://uiarc.dev/components/blocks/cohort-retention) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Support widget](https://uiarc.dev/components/blocks/support-widget) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Uptime status](https://uiarc.dev/components/blocks/uptime-status) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Usage forecast](https://uiarc.dev/components/blocks/usage-forecast) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [MRR waterfall](https://uiarc.dev/components/blocks/mrr-waterfall) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Webhooks](https://uiarc.dev/components/blocks/webhooks) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Roles and permissions](https://uiarc.dev/components/blocks/roles-permissions) | block | pro | Blocks | 后续评估 | PassAuth：参考变更预览；真实角色、保存、审计与权限仍归原后端 |
| [Metric explorer](https://uiarc.dev/components/blocks/metric-explorer) | block | pro | Blocks | 按需评估 | Stoka；Richer：维持原始数据范围与明细可追溯性 |
| [Activity terrain](https://uiarc.dev/components/blocks/activity-terrain) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Revenue globe](https://uiarc.dev/components/blocks/revenue-globe) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Customer galaxy](https://uiarc.dev/components/blocks/customer-galaxy) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Semantic zoom](https://uiarc.dev/components/blocks/semantic-zoom) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Layout morph](https://uiarc.dev/components/blocks/layout-morph) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Agent run](https://uiarc.dev/components/blocks/agent-run) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Week calendar](https://uiarc.dev/components/blocks/week-calendar) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Scroll story](https://uiarc.dev/components/blocks/scroll-story) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Spotlight grid](https://uiarc.dev/components/blocks/spotlight-grid) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Invite people](https://uiarc.dev/components/blocks/invite-people) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Cart drawer](https://uiarc.dev/components/blocks/cart-drawer) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Pricing calculator](https://uiarc.dev/components/blocks/pricing-calculator) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [AI chat](https://uiarc.dev/components/blocks/ai-chat) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Checkout summary](https://uiarc.dev/components/blocks/checkout-summary) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Site header](https://uiarc.dev/components/blocks/site-header) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Site footer](https://uiarc.dev/components/blocks/site-footer) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Hero section](https://uiarc.dev/components/blocks/hero-section) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [FAQ section](https://uiarc.dev/components/blocks/faq-section) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Contact section](https://uiarc.dev/components/blocks/contact-section) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Settings command](https://uiarc.dev/components/blocks/settings-command) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Live checkout](https://uiarc.dev/components/blocks/checkout-live) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Kanban board](https://uiarc.dev/components/blocks/kanban-board) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Usage billing](https://uiarc.dev/components/blocks/usage-billing) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [AI side panel](https://uiarc.dev/components/blocks/ai-side-panel) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Research run](https://uiarc.dev/components/blocks/research-run) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [KPI drilldown](https://uiarc.dev/components/blocks/kpi-drilldown) | block | pro | Blocks | 按需评估 | Stoka；Richer：完善已有摘要与明细关联，不新增统计口径 |
| [Blog grid](https://uiarc.dev/components/blocks/blog-grid) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Comparison table](https://uiarc.dev/components/blocks/comparison-table) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Feature bento](https://uiarc.dev/components/blocks/feature-bento) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Stats band](https://uiarc.dev/components/blocks/stats-band) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [CTA section](https://uiarc.dev/components/blocks/cta-section) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Newsletter signup](https://uiarc.dev/components/blocks/newsletter-signup) | block | free | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Product listing](https://uiarc.dev/components/blocks/product-listing) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Product detail](https://uiarc.dev/components/blocks/product-detail) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Help center](https://uiarc.dev/components/blocks/help-center) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Hero signup](https://uiarc.dev/components/blocks/hero-signup) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Search results](https://uiarc.dev/components/blocks/search-results) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Environment variables](https://uiarc.dev/components/blocks/env-variables) | block | pro | Blocks | 按需拆解 | 确有相同任务的页面：仅参考局部交互，不整体迁移样例数据、页面或业务规则 |
| [Market terminal](https://uiarc.dev/components/blocks/market-terminal) | block | pro | Blocks | 暂不引入 | 无当前业务任务：营销、电商或订阅示例与当前 Trada 日常操作无直接对应 |
| [Budget variance](https://uiarc.dev/components/blocks/budget-variance) | block | pro | Blocks | 条件适用 | 已有相同业务口径的分析页：费用预算有特定好坏方向，不能直接套到供应链与利润 |
| [Choropleth explorer](https://uiarc.dev/components/blocks/choropleth-explorer) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Small multiples](https://uiarc.dev/components/blocks/small-multiples) | block | pro | Blocks | 按需评估 | Stoka；Richer：仅用于同一指标同期间的多序列比较，保留精确表格 |
| [Connected scatter](https://uiarc.dev/components/blocks/connected-scatter) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Horizon chart](https://uiarc.dev/components/blocks/horizon-chart) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Line replay](https://uiarc.dev/components/blocks/line-replay) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [Exploded view](https://uiarc.dev/components/blocks/exploded-view) | block | pro | Blocks | 按业务问题筛选 | Stoka；Richer（有真实数据时）：展示方式不构成业务模型；先证明有用且口径一致 |
| [AI answer](https://uiarc.dev/components/blocks/ai-answer) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Model picker](https://uiarc.dev/components/blocks/model-picker) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Model arena](https://uiarc.dev/components/blocks/model-arena) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Prompt studio](https://uiarc.dev/components/blocks/prompt-studio) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Document extraction](https://uiarc.dev/components/blocks/document-extract) | block | pro | Blocks | 优先试点 | Expenses；Buttercheck：只消费已有原文证据；不改识别引擎和正式确认流程 |
| [Agent memory](https://uiarc.dev/components/blocks/agent-memory) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Agent tasks](https://uiarc.dev/components/blocks/agent-tasks) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Agent approvals](https://uiarc.dev/components/blocks/agent-approvals) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Agent routines](https://uiarc.dev/components/blocks/agent-routines) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Agent orchestrator](https://uiarc.dev/components/blocks/agent-orchestrator) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [MCP servers](https://uiarc.dev/components/blocks/mcp-servers) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Knowledge base](https://uiarc.dev/components/blocks/knowledge-base) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
| [Eval suite](https://uiarc.dev/components/blocks/eval-suite) | block | pro | Blocks | 未来能力参考 | 需要独立立项的 AI 功能：前端模块不能代替模型、检索、工具权限和真实任务后端 |
