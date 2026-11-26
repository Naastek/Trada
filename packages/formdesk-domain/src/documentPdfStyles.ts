const A4_LANDSCAPE_WIDTH_MM = 297
const A4_LANDSCAPE_HEIGHT_MM = 210
// Chrome prints PingFang SC and IBM Plex as Type 3 fonts on macOS, which many PDF editors cannot edit.
const PDF_SANS_FONT_STACK =
  '"MiSans", "STHeiti", "Songti SC", "WenQuanYi Micro Hei", "Microsoft YaHei", "SimHei", sans-serif'
const PDF_SERIF_FONT_STACK =
  '"MiSans", "STHeiti", "Songti SC", "WenQuanYi Micro Hei", "Microsoft YaHei", "SimHei", serif'

export function buildStyles(): string {
  return `
    @page {
      size: A4 landscape;
      margin: 0;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      width: ${A4_LANDSCAPE_WIDTH_MM}mm;
      height: ${A4_LANDSCAPE_HEIGHT_MM}mm;
      background: #ffffff;
      color: #1f1a15;
      font-family: ${PDF_SANS_FONT_STACK};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    body {
      display: block;
    }

    .paper-sheet {
      position: relative;
      display: grid;
      width: 100%;
      height: 100%;
      padding: 0.68rem 0.82rem 0.74rem;
      border: 0;
      border-radius: 0.42rem;
      background: #fff;
      color: #1f1a15;
      overflow: hidden;
    }

    .paper-table-shell {
      overflow: hidden;
      border: 1px solid #7d725f;
      border-radius: 0.56rem;
      background: #fff;
    }

    .paper-table {
      width: 100%;
      height: 100%;
      border-collapse: separate;
      border-spacing: 0;
      table-layout: fixed;
      font-size: 0.76rem;
      background: transparent;
    }

    .paper-table th,
    .paper-table td {
      padding: 0.28rem 0.18rem;
      border-right: 1px solid #ddd3c4;
      border-bottom: 1px solid #ddd3c4;
      text-align: center;
      vertical-align: middle;
      line-height: 1.22;
      white-space: nowrap;
      word-break: normal;
    }

    .paper-table tr:last-child > th,
    .paper-table tr:last-child > td {
      border-bottom: 0;
    }

    .paper-table tr > th:last-child,
    .paper-table tr > td:last-child {
      border-right: 0;
    }

    .delivery-sheet__meta--receiver tr:last-child > td:last-child {
      border-right: 1px solid #ddd3c4;
    }

    .paper-table th {
      background: #f4efe6;
      font-weight: 700;
      color: #2c241b;
    }

    .paper-cell--wrap {
      white-space: normal !important;
      word-break: break-word;
    }

    .paper-cell--wrap .paper-value-text {
      white-space: normal;
      word-break: break-word;
    }

    .paper-cell--batch,
    .paper-cell--batch .paper-value-text--multiline {
      white-space: normal;
      word-break: keep-all;
    }

    .paper-value-text.paper-value-text--multiline {
      display: inline-block;
    }

    .paper-value-text {
      display: inline-flex;
      width: 100%;
      min-height: 1.08rem;
      align-items: center;
      justify-content: center;
      color: inherit;
      line-height: 1.08;
    }

    .paper-value-text--empty {
      color: rgba(20, 25, 23, 0.55);
    }

    .pickup-sheet {
      grid-template-rows: auto minmax(0, 1fr) auto auto auto;
      gap: 0.28rem;
    }

    .pickup-sheet__service-company {
      font-size: 0.96rem;
      font-weight: 700;
      letter-spacing: 0.12em;
      color: #665945;
    }

    .pickup-sheet__header {
      display: grid;
      justify-items: center;
      gap: 0.16rem;
      padding-top: 0.08rem;
    }

    .pickup-sheet__header h2 {
      margin: 0;
      font-family: ${PDF_SERIF_FONT_STACK};
      font-size: 1.34rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #2b241b;
    }

    .pickup-sheet__header p {
      margin: 0;
      width: 100%;
      font-size: 0.68rem;
      line-height: 1.32;
      color: #4d4336;
    }

    .pickup-sheet__company {
      display: block;
      width: 100%;
      font-size: 0.84rem;
      font-weight: 700;
      text-align: left;
      color: #352c22;
    }

    .pickup-sheet__company-row {
      display: flex;
      width: 100%;
      align-items: center;
      gap: 0.22rem;
      font-size: 0.74rem;
      color: #493f31;
    }

    .pickup-sheet__table-shell {
      display: flex;
      min-height: 0;
    }

    .pickup-sheet__table th,
    .pickup-sheet__table td,
    .delivery-sheet__meta th,
    .delivery-sheet__meta td,
    .delivery-sheet__detail th,
    .delivery-sheet__detail td {
      padding: 0.24rem 0.18rem;
      font-size: 0.67rem;
    }

    .delivery-sheet__detail th,
    .delivery-sheet__detail td {
      padding: 0.18rem 0.12rem;
      font-size: 0.6rem;
    }

    .pickup-sheet__table tbody tr td {
      height: 1.06rem;
    }

    .pickup-sheet__col--seq { width: 4.1%; }
    .pickup-sheet__col--plate { width: 8.8%; }
    .pickup-sheet__col--product { width: 10%; }
    .pickup-sheet__col--spec { width: 7%; }
    .pickup-sheet__col--tonnage { width: 6%; }
    .pickup-sheet__col--quantity { width: 6%; }
    .pickup-sheet__col--driver { width: 6.2%; }
    .pickup-sheet__col--phone { width: 9%; }
    .pickup-sheet__col--id-card { width: 15%; }
    .pickup-sheet__col--warehouse { width: 6.5%; }
    .pickup-sheet__col--batch { width: 11%; }
    .pickup-sheet__col--notes { width: 10.4%; }

    .pickup-sheet__meta-bar {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto;
      align-items: center;
      gap: 0.42rem;
      padding: 0.34rem 0.54rem;
      border: 1px solid #bdb29f;
      background: #faf7f1;
      font-size: 0.68rem;
      line-height: 1.2;
      color: #453b2f;
    }

    .pickup-sheet__meta-item {
      display: inline-flex;
      min-width: 0;
      align-items: center;
      gap: 0.24rem;
      white-space: nowrap;
    }

    .pickup-sheet__meta-item--contract {
      min-width: 0;
      justify-content: flex-start;
    }

    .pickup-sheet__meta-item:not(.pickup-sheet__meta-item--contract) {
      min-width: 8.8rem;
      justify-content: flex-end;
    }

    .pickup-sheet__meta-bar strong {
      font-size: 0.78rem;
      font-weight: 700;
      white-space: nowrap;
      color: #2e261d;
    }

    .pickup-sheet__instructions {
      display: grid;
      gap: 0.08rem;
      min-height: 0;
      padding: 0.28rem 0.42rem;
      border: 1px solid rgba(188, 86, 86, 0.34);
      background: #fff9f8;
      color: #a14d4d;
      font-size: 0.62rem;
      font-weight: 700;
      line-height: 1.28;
    }

    .pickup-sheet__instructions p {
      margin: 0;
    }

    .pickup-sheet__footer,
    .delivery-sheet__footer {
      min-height: 0;
      margin-top: auto;
    }

    .signature-canvas {
      position: relative;
      overflow: visible;
      border: 1px solid #7d725f;
      border-radius: 0.68rem;
      background: #fff;
    }

    .pickup-sheet__signature-canvas {
      min-height: 8.2rem;
      height: 8.2rem;
      padding: 0;
      background: #fff;
    }

    .pickup-sheet__signature-grid {
      position: absolute;
      inset: 0;
      z-index: 1;
      display: grid;
      grid-template-columns: 1.25fr 1.25fr 0.85fr 0.85fr;
    }

    .pickup-sheet__signature-cell {
      display: flex;
      min-width: 0;
      flex-direction: column;
      justify-content: space-between;
      gap: 0.34rem;
      padding: 0.5rem 0.54rem 0.4rem;
      border-right: 1px solid #ded5c7;
    }

    .pickup-sheet__signature-cell:last-child {
      border-right: 0;
    }

    .pickup-sheet__signature-label {
      font-size: 0.66rem;
      font-weight: 700;
      color: #5b4f40;
    }

    .delivery-sheet {
      grid-template-rows: auto auto auto minmax(5.1rem, 1fr) auto;
      gap: 0.18rem;
    }

    .delivery-sheet > .paper-table-shell + .paper-table-shell {
      border-top: 1px solid #7d725f;
    }

    .delivery-sheet__header {
      display: grid;
      justify-items: center;
      gap: 0.14rem;
      padding-top: 0.08rem;
      padding-bottom: 0.12rem;
    }

    .delivery-sheet__header h2 {
      margin: 0;
      font-size: 0.96rem;
      font-weight: 700;
      letter-spacing: 0.12em;
      color: #665945;
    }

    .delivery-sheet__header h3 {
      margin: 0;
      font-family: ${PDF_SERIF_FONT_STACK};
      font-size: 1.4rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #2b241b;
    }

    .delivery-sheet__meta th[rowspan] {
      background: #f4efe6;
      letter-spacing: 0.08em;
      color: #5a4e40;
    }

    .delivery-sheet__detail-wrap {
      display: grid;
      align-content: stretch;
      min-height: 0;
      margin-top: 0.08rem;
    }

    .delivery-sheet__detail-shell {
      display: flex;
      min-height: 0;
    }

    .delivery-sheet__col--label { width: 8.5%; }
    .delivery-sheet__col--wide { width: 24%; }
    .delivery-sheet__col--compact { width: 14%; }
    .delivery-sheet__col--receiver-title { width: 10%; }
    .delivery-sheet__col--mid { width: 18%; }
    .delivery-sheet__col--seq { width: 5%; }
    .delivery-sheet__col--product { width: 20%; }
    .delivery-sheet__col--spec { width: 14%; }
    .delivery-sheet__col--unit { width: 7%; }
    .delivery-sheet__col--tonnage { width: 13%; }
    .delivery-sheet__col--quantity { width: 13%; }
    .delivery-sheet__col--batch { width: 13%; }
    .delivery-sheet__col--notes { width: 15%; }

    .delivery-sheet__detail tbody tr td {
      height: 1.08rem;
    }

    .delivery-sheet__total-row td {
      height: 0.7rem;
      padding-top: 0.1rem;
      padding-bottom: 0.1rem;
      background: #faf6ef;
      color: #3c3126;
      font-size: 0.72rem;
      font-weight: 700;
    }

    .delivery-sheet__signature-canvas {
      min-height: 6.9rem;
      height: 6.9rem;
      padding: 0;
      background: #fff;
    }

    .delivery-sheet__signature-grid {
      position: absolute;
      inset: 0;
      z-index: 1;
      display: grid;
      grid-template-columns: 1.2fr 1.2fr 1fr 1fr;
    }

    .delivery-sheet__signature-slot {
      display: flex;
      align-items: flex-start;
      justify-content: flex-start;
      padding: 0.5rem 0.54rem;
      border-right: 1px solid #ded5c7;
      font-size: 0.68rem;
      font-weight: 700;
      color: #5b4f40;
    }

    .delivery-sheet__signature-slot:last-child {
      border-right: 0;
    }

    .signature-layer-static {
      position: absolute;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: center;
      transform-origin: center;
    }

    .signature-layer-static img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      user-select: none;
    }
  `
}
