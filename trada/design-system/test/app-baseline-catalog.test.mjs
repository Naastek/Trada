import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import { catalogBindingDigest, validateCatalogV2 } from './catalog-schema-v2.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const sha = value => createHash('sha256').update(value).digest('hex')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' && value.trim().length > 0
const strings = value => Array.isArray(value) && value.length > 0 && value.every(text)
const own = (value, key) => Object.hasOwn(value, key)
const dispositions = {
  passauth: 'retain-specialized', formdesk: 'retain-specialized', stoka: 'retain-specialized', seal: 'retain-specialized',
  expenses: 'converge', richer: 'converge', calculator: 'converge', folio: 'converge', buttercheck: 'converge', label: 'retain-specialized',
}
const coreStates = ['normal', 'empty', 'loading', 'error', '401', '403', 'readonly']
const pageFields = ['id', 'urlState', 'entry', 'owner', 'states', 'disposition', 'runtimeEvidence', 'evidence', 'unknowns', 'urlProof']
const appFields = ['app', 'owner', 'entry', 'urlState', 'task', 'disposition', 'runtimeEvidence', 'unknowns', 'pages']
const proofFields = ['location', 'key', 'value', 'kind', 'source', 'anchors', 'limits']
// These locations/symbols are independently audited source contracts, not catalog-provided selectors.
const enumerations = [
  { app: 'passauth', source: 'frontend/apps/platform/src/App.tsx', symbol: 'PASSAUTH_VIEWS', location: 'query', key: 'view', count: 4 },
  { app: 'formdesk', source: 'frontend/apps/formdesk/src/App.tsx', symbol: 'viewKeys', location: 'hash', key: 'hash', count: 10 },
]
// Audited inventory: id, URL, evidence/proof/state/unknown minima. These are fixed independently of
// runtime catalog reads; source enumerations below additionally detect missing/new PassAuth/FormDesk views.
// Counts preserve optional/test evidence and pending state dimensions. New/changed page routes need
// an explicit inventory review; arbitrary extra object properties remain allowed.
const requiredPages = {
  passauth: [
    ['passauth.login', 'pathname=/trada/login', 6, 2, 12, 4],
    ['passauth.account', 'view=account', 2, 1, 9, 4],
    ['passauth.permissions', 'view=permissions', 3, 1, 11, 4],
    ['passauth.account-detail', 'view=permissions&account=:accountId&section=:detailSection', 5, 3, 11, 4],
    ['passauth.permission-debug', 'view=permission-debug', 3, 1, 9, 4],
    ['passauth.feishu-settings', 'feishuSettings=1', 3, 1, 10, 4],
    ['passauth.feishu-integration', 'view=feishu&integration=:integrationSection&connection=:connectionId&integrationPage=:integrationPage', 4, 4, 12, 5],
  ],
  formdesk: [
    ['formdesk.draft', '#draft', 6, 2, 12, 7],
    ['formdesk.customers', '#customers', 6, 2, 11, 6],
    ['formdesk.service-companies', '#serviceCompanies', 6, 2, 9, 6],
    ['formdesk.upstream-companies', '#upstreamCompanies', 6, 2, 9, 7],
    ['formdesk.products', '#products', 6, 2, 11, 6],
    ['formdesk.contracts', '#contracts', 6, 2, 9, 7],
    ['formdesk.warehouses', '#warehouses', 6, 2, 11, 6],
    ['formdesk.signing-presets', '#signingPresets', 6, 2, 10, 6],
    ['formdesk.settings', '#settings', 7, 2, 9, 7],
    ['formdesk.accounts', '#accounts', 7, 2, 11, 7],
    ['formdesk.feishu-settings', 'feishuSettings=1', 5, 2, 10, 5],
  ],
  stoka: [
    ['stoka-full-matrix-overview', 'view=full_matrix&subview=overview', 3, 2, 7, 3],
    ['stoka-full-matrix-matrix', 'view=full_matrix&subview=matrix', 3, 2, 7, 4],
    ['stoka-full-matrix-supply_demand_table', 'view=full_matrix&subview=supply_demand_table&sdtContext=:drilldownContext&sdt=:tableState', 4, 4, 7, 4],
    ['stoka-full-matrix-shortage_processing', 'view=full_matrix&subview=shortage_processing&sdtContext=:drilldownContext', 4, 3, 7, 3],
    ['stoka-plan-analysis', 'view=plan_analysis&paView=:analysisViewId&pa=:analysisState', 4, 3, 7, 4],
    ['stoka-inventory', 'view=inventory', 3, 1, 7, 4],
    ['stoka-demands', 'view=demands', 3, 1, 7, 4],
    ['stoka-customer-workbench', 'view=customer_workbench', 3, 1, 7, 4],
    ['stoka-products', 'view=products', 3, 1, 7, 4],
    ['stoka-warehouses', 'view=warehouses', 3, 1, 7, 3],
    ['stoka-settings', 'view=settings', 3, 1, 7, 4],
    ['stoka-logs', 'view=logs', 3, 1, 7, 4],
    ['stoka-sku-trend', 'view=sku_trend&sdtContext=:drilldownContext', 4, 2, 7, 4],
  ],
  seal: [
    ['seal-workbench', 'view=workbench&case=:caseId', 2, 2, 7, 3],
    ['seal-drafts', 'view=drafts', 2, 1, 7, 3],
    ['seal-archive', 'view=archive', 2, 1, 7, 4],
    ['seal-assets', 'view=assets', 2, 1, 7, 3],
    ['seal-feishu', 'view=feishu&integrationEmbed=1', 2, 2, 7, 3],
    ['seal-personal-feishu', 'feishuAccount=1', 2, 1, 7, 3],
    ['seal-feishu-bound-callback', 'feishuBound=:connectionId', 2, 1, 7, 3],
  ],
  expenses: [
    ['expenses-workbench', 'view=workbench&batch=:batchId', 3, 2, 7, 3],
    ['expenses-feishu', 'view=feishu&integrationEmbed=1', 3, 2, 7, 3],
    ['expenses-feishu-inbox', 'view=feishu-inbox', 3, 1, 7, 3],
    ['expenses-rules', 'view=rules', 3, 1, 7, 3],
    ['expenses-test', 'view=test', 2, 1, 7, 3],
    ['expenses-audit', 'view=audit', 2, 1, 7, 3],
    ['expenses-pdf-export-settings', 'view=pdf-export-settings', 3, 1, 7, 3],
    ['expenses-feishu-identities', 'view=feishu-identities&connection=:connectionId&integrationEmbed=1', 3, 3, 7, 3],
  ],
  richer: [
    ['richer-analysis', 'view=analysis', 3, 1, 7, 3],
    ['richer-access', 'view=access', 3, 1, 7, 3],
    ['richer-settings', 'view=settings', 3, 1, 7, 3],
    ['richer-business-current', 'view=business&subview=current&layout=:businessLayout&customerGroup=:customerGroupId&businessPortfolio=:portfolioId&deal=:dealId', 4, 7, 7, 5],
    ['richer-business-full_cycle', 'view=business&subview=full_cycle&layout=:businessLayout&customerGroup=:customerGroupId&businessPortfolio=:portfolioId&deal=:dealId', 4, 7, 7, 5],
    ['richer-global-ledger-contracts', 'view=globalLedger&subview=contracts&ledgerView=:contractLayout', 3, 3, 7, 3],
    ['richer-global-ledger-orders', 'view=globalLedger&subview=orders', 3, 2, 7, 3],
    ['richer-global-ledger-reconciliation', 'view=globalLedger&subview=reconciliation', 3, 2, 7, 3],
    ['richer-master-data-entities', 'view=masterData&subview=entities&masterSearch.entities=:search', 3, 3, 7, 3],
    ['richer-master-data-customerGroups', 'view=masterData&subview=customerGroups&masterSearch.customerGroups=:search', 3, 3, 7, 3],
    ['richer-master-data-parties', 'view=masterData&subview=parties&masterSearch.parties=:search', 3, 3, 7, 3],
    ['richer-master-data-categories', 'view=masterData&subview=categories&masterSearch.categories=:search', 3, 3, 7, 3],
    ['richer-master-data-products', 'view=masterData&subview=products&masterSearch.products=:search', 3, 3, 7, 3],
    ['richer-input-draft', 'inputDraftId=:inputDraftId', 2, 1, 7, 3],
  ],
  calculator: [['calculator-workspace', 'record=:recordId', 2, 1, 7, 3]],
  folio: [
    ['folio-catalog', 'view=:catalogKey&record=:recordId&q=:query&status=:status&sort=:columnKey&order=:direction', 2, 6, 7, 3],
    ['folio-legacy-kind', 'kind=:catalogOrActivityKey', 2, 1, 7, 3],
    ['folio-contacts', 'view=contacts&record=:contactId', 3, 2, 7, 3],
    ['folio-history', 'view=history', 3, 1, 7, 3],
    ['folio-tasks', 'view=tasks&tasks_status=:taskStatus&tasks_assignee=:authUserId', 3, 3, 7, 3],
    ['folio-source-lookup', 'sourceApp=:sourceApp&sourceTable=:sourceTable&sourceId=:sourceId&sourceKind=:sourceKind', 2, 4, 7, 3],
    ['folio-legacy-create', 'view=:catalogKey&action=create', 2, 2, 7, 3],
    ['folio-embedded', 'view=:catalogKey&embed=1', 2, 2, 7, 3],
  ],
  buttercheck: [['buttercheck-workspace', 'task=:taskId&batch=:batchId', 2, 2, 7, 4]],
  label: [['label-editor', 'view=editor&sample=:sampleNumber', 2, 2, 7, 3]],
}
// Fixed reviewed identity fingerprints exclude content hashes and anchor text. Content hashes and
// anchors are validated against files on every run; changing identities needs a separate inventory review.
const auditedIdentities = {
  "passauth.login": "0d59a1e8f9859cde9e5656fd5ffbc424362ab49a06beda63c4983b62dacd373d:7863aa1d12d0dfadfbfa4f492f9006d1ca74e953aa08054f08afceac304ca91c",
  "passauth.account": "6d09de85905baec1996276bf0ea755339ab1b7e054103933f642c3bae54f6c14:28de6b1fbeb1519499c161bb4cb13b24be71744782255b04c38fdccc49717f69",
  "passauth.permissions": "d0d9a89638e19cdc72505ce21aad5fbc17c089a1ed5fd421409106f9b2b7b65d:4355fca996d8f992a57b350b627157b5c3e51ba4713467fdaa4837b3b62ea2b2",
  "passauth.account-detail": "c23e9b571af7ff42a97227d6f9cb5787832bdf1662acf1f4c2428e7d2b249c4b:d5a7f0630ef2f1329a3a6d49e903291b3b5ba557c06dda8b6eb41a7d4f875f16",
  "passauth.permission-debug": "3368fabceef7950de3bb8a24169ac7469a77d721358a8effdeb2f30a4725fac3:e6e64547d71ec119dd35e1efd3dd43cb9743359b51684b5887714cc1da04e810",
  "passauth.feishu-settings": "131a7adf70527ed25f79c0cff3b5772576c6181b5f112b0f138c8257cf940043:509dbbe5d78c8111b9b74b74a257a8f87f71ac970e8e016ce7128d8901dceb66",
  "passauth.feishu-integration": "19bab93b76e6591798e9093a5f0ba7f005e40d383b88ed7f872587a6fda51cc0:257c3759094f61980bc41595ef02d0654bdf240dbb39b01d17a7dc1be0f2c3f4",
  "formdesk.draft": "9aad9c841e993b15e1643a49504b84226bdd488bf8d3b4c17ce4f48e27fc383a:37beca7f671cbd9d91ad7a7851f65c1101417d62cfe7145db924ddbe659f86f1",
  "formdesk.customers": "c7b87af9569cfee3cadf42def621c78d376f9c0d1aacc33b97bc945ed6a1adff:703ef4212ec89bf0a52fdcf4e278eb16afdf4b3cb04eeadc6740489864e3209a",
  "formdesk.service-companies": "c7b87af9569cfee3cadf42def621c78d376f9c0d1aacc33b97bc945ed6a1adff:07f40f32362318ff780ff50e03f72aad4c987e61d52955cbe00f3ce882c75c59",
  "formdesk.upstream-companies": "9bc13e9f268b7199fd60d3fb1a9ebbac0820972163984b5ac182cc56bc5f4d32:5f1b53eac959416c50642ebc73ad83d373a0409598405603a3891dc5fa7ba4b1",
  "formdesk.products": "c7b87af9569cfee3cadf42def621c78d376f9c0d1aacc33b97bc945ed6a1adff:921bba3f20ca36b7545850ffa43b1da23c641852ee1008024cf98352845bca09",
  "formdesk.contracts": "9bc13e9f268b7199fd60d3fb1a9ebbac0820972163984b5ac182cc56bc5f4d32:864a05fccad8d8830e68f37bfaa1c742ab3ff43f0d4d80f296d5f2c0c93c2697",
  "formdesk.warehouses": "9bc13e9f268b7199fd60d3fb1a9ebbac0820972163984b5ac182cc56bc5f4d32:f8bdf93b789b2547dfddd1073a6fa1f4e902321b7836302fad680cb06550ee5b",
  "formdesk.signing-presets": "c7b87af9569cfee3cadf42def621c78d376f9c0d1aacc33b97bc945ed6a1adff:ff6213db24862e1ba345f18531c8e73c05141e816a64c6de83958490a199babd",
  "formdesk.settings": "9060a9c33c2efb04380829b379e6767f71ec89f1f7c9be7d646a7bb08e0af115:1177952e2b8e796d9cfeb7f56744703201d08d5afd8122419a96bc2a7e55bb3e",
  "formdesk.accounts": "10ec86de02370aa371361fbb19726a04401001ad19bc3db9c79bdbe84bae029d:321718565caa4cbfdae1efdf31c4964c1fabdf91fc5dbeec333592d0ffd95200",
  "formdesk.feishu-settings": "fb77ed74654aeb43f773ec7fc97b5fb133f4c43112924158c65b6b5d4a6455b1:c6484aa8b5c31321ccb05f31b35558e25ccb6a597df3f17f801f9db5afa1e55d",
  "stoka-full-matrix-overview": "f0494d9bb705ed51bae7769840fceff1491aa6f6fea24bab13748d8f64d63864:334907b8de2dc062a87109be3a5a84e6f674864787f49a4e611e443e0ddb0272",
  "stoka-full-matrix-matrix": "2409aa2d13a4b3526c97efd0c82c08cb6fb2e785125c33cb470d1a2f1b8d46c3:a379dbb9d42b5568aeea4a6eec9cc4ad319625c24ede415a4fa835e4d9f142fc",
  "stoka-full-matrix-supply_demand_table": "71053b9bcfade51aeac5996ea7251f09d9b629c03d66ea589de7684a78c51a46:c5800cc28b9f780fbdadaa57272aefe3e89fcdc76f8a4c9a14456d482146390c",
  "stoka-full-matrix-shortage_processing": "dd2cdc94141239bc46d36050a951b49ebeda893800dec7618b549afd5578ec71:07f8d720e901e19ddaa3e842e1559dd210cb2cac328191dd90d15f8ea222bf1c",
  "stoka-plan-analysis": "97100e226c00793abb2f822831c2d5a9da32fec1474d96f10d19e205dac8ad7d:af81b95e804be6e97a624f354267ea043bd61e7ad32b311e321fe2c65865689b",
  "stoka-inventory": "a3c01184a6f9bbdee00763ba52fd1e4357d29419cfcc1f7ebd5ccd1fefd13eb9:28bfbf4f26ded1109107e2c63017003a81bdd40ba0be9f737f12958cce027f4d",
  "stoka-demands": "a10ded3a698ac025a2aff08527247a27dae624aed092b81f15c83ea974775947:a9d66ecbf8a74c443c8eed4884d9cfe5f554e3010ffb1c9eaeb4a1f6db235243",
  "stoka-customer-workbench": "75294aaadb6ddef2dc7c32da6ba759c547cb8f8a7e3a944c856525d50768f848:c23739ea44ca53e05a583ac7611fdc260fcd552dbb466d795a008afddf20b2f5",
  "stoka-products": "010fc3b581c816a804eb8d6e96876d3d88bd8fe5a3ea6fd5282d1f775b834573:1578b8a0d28c983af11ec51b88828356df15d03e37b82cbf9585dfedc1276e50",
  "stoka-warehouses": "010fc3b581c816a804eb8d6e96876d3d88bd8fe5a3ea6fd5282d1f775b834573:cad0abc975023ffcab403a1ef0b627df986a429bc032c28fed1aab403312edd6",
  "stoka-settings": "27b4594a45fb679e0e57aaa48a43c15007503e0397bdfa247847df0b0aa8ff7d:f26bcd4b9e62c36e3d0df57462e014485b9b61d6d97879d5a8184cd76becba9a",
  "stoka-logs": "a7ae505b264ea2a1260098c7b44218719da620ff23f8ac9bcac6933b21a992ab:3f28b527d1324df2c2bb719ea52d718f78b92024d6580c97a2484536c686bb35",
  "stoka-sku-trend": "0d48d3b70841e197b1b9be61c85a64b68d7aee979ef9bc877b9920c21218ba88:8479a381031b93f4d676cd8ac3174cf8ad71a7208f62493756523a7d37ae821e",
  "seal-workbench": "aabe4dcc617c450d4fb7ae384a6c02573417f0c0d53818a41dc9b1f86ab0632e:05d386fcc08f3aa3e686e478a4651045ac24301c34d5ba17687347e83f5779ab",
  "seal-drafts": "ed3163917bf2979ff091919ee4bd72dc92df209bda843f72f25cfd952ef787a8:701bab21f60f108eef8e417ed84ac2dbfb79ddfc39a42e0fea97dc1514c39d50",
  "seal-archive": "3ce4f8948b72af8212f5e5370a148e8fadc7fb1ca4c743978bb141bf1a2b58f7:b398b93b4d09c50f3903a7c35cfa74ae5c6e6e713d3b1f5fe17c49962d06c70d",
  "seal-assets": "5be7f57ad6361b2a5f761cade60ed86c7d69cc7b381b4fb1b0f1285134a80e4d:270648dfeea38d126604e24fdcce3ae1474fc16440d0a07b750f1a2487e1da41",
  "seal-feishu": "b77970f719cc1c7c13aa712f9f9b79dfb274096963d1639ee03076108f0b6e84:50a913abea696ba3f1cd0b33b266d2f1900450b407356a966910dabb31e4a421",
  "seal-personal-feishu": "efc9321ae86261138a42d19703919a44d6f769153124bb60532c66bae89c1741:5178ebd4ff2f3209ffc29cc01f51fdaa39326b9cc74ca7ec1cf2c1a98fff6faf",
  "seal-feishu-bound-callback": "d81c823251c8a1fcb39440a1628e97116f8a73bd1b05c4499ca4811950a3d0e7:a0d37d41263ca0ba681590e69d2ea531f2b43640613a884db6f493785dd5d21e",
  "expenses-workbench": "93e89242244c4a4cb31729df9fcde16ea8057428faa5303afb9721d6a20349b7:f30f142ad22b30028ef69a377c09f55993bd38bf49c71d08b6bdd8c010fec6eb",
  "expenses-feishu": "ecd47e9ce4568606cfa0fe11906611b1bf061d79d14ba0953ffa4c361bf04acc:ee9f5da334ecc471c2897ee3991b065eba50dc2b695a451182e128163fd2cd1c",
  "expenses-feishu-inbox": "23333782f4b21eeb29e753def51d4e27003805e3cc1ce203ad31749392ffb6ec:cd9e52feab0504478e2a23ffff205aac5320a5aa288e1c511a9c32ee2c9fe231",
  "expenses-rules": "0c37a8288a96194ba1f0496623e71ec47b660989f11595be5a6f4f7872797681:53019d4810ea01589dbaf43bc78b8a572c47c90d88dcfcf29744dd6b16565243",
  "expenses-test": "985b5d949fc29aa2847f9f988e83a3493e08024dbc48f2935eddf03447480cbf:434cfae2f240e23b331efc351b2041c0a1ee8ed55cc3933164a679a6ae469396",
  "expenses-audit": "985b5d949fc29aa2847f9f988e83a3493e08024dbc48f2935eddf03447480cbf:f83d27a588065509b9eae8f4acafcca982bba85e60c5b18fec5082dc68babbf9",
  "expenses-pdf-export-settings": "158686949415457ab40846ec07e23744b57cdb53848e5f27c72486bf6ba3fef5:748b98ea4ea9e0ddf59df3d64f91f4c344c5748cce4ecfe3ffecab85a7b51be1",
  "expenses-feishu-identities": "001caeaac852e6d82158ac215bc74e8c4247e5d6f6d490ee739e87e5d3ed47a0:ace863ec0cc1320121b8c841692dd867bb8970f578be2c9d3ef9cef9851fb2b2",
  "richer-analysis": "cec58e10a2f211d5b6e9fc28a62349219ef22e2366bc1892ed48d1aa41eaaa08:54d2046c318869019838a8bce336a8688504303fa67b57fb59c876d42098641e",
  "richer-access": "6d92ad9ee22b400df1d17e99048db03160cd23c78e49092a3718062d86a1d24c:57a50bc45936421c5cf48537976914c4b8409412f4b6cd15d2bc302084ac3fc6",
  "richer-settings": "9fa27025278e63f6447e308d47856b81acb2fb023fe8b39d335e2667c89ec04e:692a40f00a7401488325398a312eead378d177d072ed72d4f873692266b784e1",
  "richer-business-current": "0afdfab7464552c3b10f4442d1d9003be512938084df7d8df116a9d6de560463:532ed61f46c939de5c5d5a41f20c2e77a7bd4f4a9af97b7784c46270ce857eea",
  "richer-business-full_cycle": "0afdfab7464552c3b10f4442d1d9003be512938084df7d8df116a9d6de560463:22aa37a431436efd60c7c7bff3db0339df5040f6e32bda6d8aff97803d4b65a8",
  "richer-global-ledger-contracts": "62fa0b3cd888bdd73ce38d93b0e18aaf3a41d3c2e614b4726d5a176699b75f2a:50a0b8522531190f0a4230f5c32b68e579645acd857fbb33a037a668383ef4b7",
  "richer-global-ledger-orders": "0c970e9a9d994f8ebb15cea51d8378f6583c112ccacf670cd615c6419be4cf99:a64d7cab7eebd23687eccd4106e5bbf5ded73ffdee8e869197cc28540029894c",
  "richer-global-ledger-reconciliation": "fc41b7057dbfabf926a05c097082ecc7e69e4969f45bcf5927afb2681c45a227:42432140223cbe04d9620885094fc76621de46548b787c88382abbe57119e7f5",
  "richer-master-data-entities": "1f71eaa53256a07580afd49d2fc9bfeebf0838fff07d2e3df42b27e93232a617:6888bc4b7d3b4ad0e05775dc6bbc91eb50fd3ae06cba865dd46944f2288a0b8d",
  "richer-master-data-customerGroups": "1f71eaa53256a07580afd49d2fc9bfeebf0838fff07d2e3df42b27e93232a617:53d023d9786befccbee8a5193ef23a1818657b1c3779dbd76977d81ad82d9fd2",
  "richer-master-data-parties": "1f71eaa53256a07580afd49d2fc9bfeebf0838fff07d2e3df42b27e93232a617:9b7f4c2a2f80b002edf2f40f89ee2c9b10950287dd2b786c9b01455d72ec827f",
  "richer-master-data-categories": "1f71eaa53256a07580afd49d2fc9bfeebf0838fff07d2e3df42b27e93232a617:69ec7f65deca333f4a5b7b54affbc8cff5e0ed3eb11a33c50445224f5c84cb64",
  "richer-master-data-products": "1f71eaa53256a07580afd49d2fc9bfeebf0838fff07d2e3df42b27e93232a617:cd17530176b73b5e2d112d23647553a5c000fe3860adcbd5dee5f657bf77b734",
  "richer-input-draft": "88b51318e5243f86654f1a3236b6319ad19e49740fa0d5faadab27d85e19f90a:7ed4c1815511f96e097ef3d7c4c967e6cccc806a3402bc508333299231a84a10",
  "calculator-workspace": "315037bbfba5c906f8acfeb050a8c816082a198d0fb3e49576fe057676cfee39:58292319a4950b57cc40b4a698ae23eeb160e6b35aad5cc89d99a860e619e0f0",
  "folio-catalog": "19f7148344933fc678e633dd5bbeafa60a08160f28ea016053cfc0f9fcfb139b:0835adcd5b278ce7eb54465cfba0afc8b8d3f838a7bd41d0e06aa07f5714ccd9",
  "folio-legacy-kind": "19f7148344933fc678e633dd5bbeafa60a08160f28ea016053cfc0f9fcfb139b:d708b9622299ea2a4b2244ef7d9310fbe875a2808ac0a4943de6c8d1d467e5cf",
  "folio-contacts": "32390c54f09c707fe07dfaf56bca8c298633528183ee7d7a05ce8461d3559e9d:ba3ac301b5dc99388f08e9ad91ee21338185a23d32b2f1fadb530fb22e638811",
  "folio-history": "1d656d4cf660c15d318b49b28fa77fac902c8c22cf6e15ab8295779bbff2eb42:4716c90f464b75e98c49bdcf5d8790ecc8489ae846e4de8a58757c8a4dee3677",
  "folio-tasks": "969266582524501b5e993303f98de7266736579a5c429b8baa66553a8492bb47:fdbc17b33b141e6586337d09cae785d045b591d6d14d612f503f1f9c3ae97ae6",
  "folio-source-lookup": "19f7148344933fc678e633dd5bbeafa60a08160f28ea016053cfc0f9fcfb139b:0f12931b73034f2b436668f35a8fc5d4fda869e4989b4f5ab25132e8f2e6903f",
  "folio-legacy-create": "19f7148344933fc678e633dd5bbeafa60a08160f28ea016053cfc0f9fcfb139b:24378337da2f935b995bf638cc939326269b1f2fb1eb5aa7a0f97612b40e61dc",
  "folio-embedded": "19f7148344933fc678e633dd5bbeafa60a08160f28ea016053cfc0f9fcfb139b:6b3688fc87b42c3d70ca02385c06dd87504a8d646425fa71161d7a219c30adae",
  "buttercheck-workspace": "efd1bab90b82e4a9c0f213f55b3bbcd8cc41917d669aa8f1e70fed50fb797fd3:ef3ce79f0cb73e639f27aecd3434dc1fcf841bc08b3dd8fd96057ef55dc582d7",
  "label-editor": "08d4d550cfb2a945c5b4618fc41ddb66ef72907be1cbbdc89af9dceac65f97c6:e36815c73016fdbeac7e4af7c1d986579690fb29e209f5219ae45027105e6a0d"
}
const legacyDigests = {
  passauth: 'e32836364ad54a8ebbb37fae5978465ea16228147c3354658035174e46423dc4',
  formdesk: '03b3772732eb160f17a40e2dba26ee75431a1184384ef80abe7ff6b790b7fe02',
  stoka: 'cef7fb721df930606191e340dcba92390197ead303b74766ac8631b1fce46fdd',
  seal: '7c17afe92e8f3458b946e5cc72c16a23e12f611b2aa54fe6d081cc905d37e971',
  expenses: 'a11af00d5d31507a13de0693fad05beecb6644c18b0a889dcde1d8fe70f14e74',
  richer: '7b5753056651a9ec1eb0d6391766f867b722168ecfad0ceb8aa42231499f22f1',
  calculator: 'd887bb72a4809d06765d98697bba918db8c3e665f0e5d0a4e65513250efd817a',
  folio: '2d8a2ee07b6e703f80c0e9c6bd188610b42056a7b90a31861ce5653d0247d966',
  buttercheck: 'f4f65828eb856b4d634f3f953688430f48f8b3e113726b3a9f55df980c86cebb',
  label: 'f07112a124430d71aeedb30a84af8ef36b0d533b172118c1a9ec5427c2c2d9d3',
}

function safePath(path) {
  return text(path) && !isAbsolute(path) && !path.split(/[\\/]/).includes('..') && !path.includes('\\')
}
function snapshot() {
  const contents = new Map()
  return {
    catalog: JSON.parse(readFileSync(resolve(root, 'trada/design-system/catalog.json'), 'utf8')),
    manifest: JSON.parse(readFileSync(resolve(root, 'trada/foundation/shared/src/app-manifest.json'), 'utf8')),
    exists: path => safePath(path) && existsSync(resolve(root, path)),
    directory: path => safePath(path) && existsSync(resolve(root, path)) && statSync(resolve(root, path)).isDirectory(),
    read(path) {
      if (!contents.has(path)) contents.set(path, readFileSync(resolve(root, path)))
      return contents.get(path)
    },
  }
}
const sourceCache = new Map()
function inspect(sourcePath, bytes) {
  const source = bytes.toString('utf8')
  const cacheKey = `${sourcePath}\0${sha(bytes)}`
  if (sourceCache.has(cacheKey)) return sourceCache.get(cacheKey)
  const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, /\.tsx$/.test(sourcePath) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const literals = [], calls = [], comments = [], declarations = new Map()
  function visit(node) {
    comments.push(...ts.getLeadingCommentRanges(source, node.getFullStart()) ?? [], ...ts.getTrailingCommentRanges(source, node.end) ?? [])
    if (ts.isStringLiteralLike(node)) literals.push({ value: node.text, start: node.getStart(ast), end: node.end })
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) declarations.set(node.name.text, node.initializer)
    if (ts.isCallExpression(node)) calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  // Mask comments while retaining offsets. Anchors must occur in executable source, not comment prose.
  const chars = source.split('')
  for (const comment of comments) for (let i = comment.pos; i < comment.end; i += 1) if (!/[\r\n]/.test(chars[i])) chars[i] = ' '
  function evaluate(node, visiting = new Set()) {
    if (!node) return null
    if (ts.isStringLiteralLike(node)) return node.text
    if (ts.isIdentifier(node) && !visiting.has(node.text)) return evaluate(declarations.get(node.text), new Set([...visiting, node.text]))
    if (ts.isTemplateExpression(node)) {
      let value = node.head.text
      for (const span of node.templateSpans) {
        const part = evaluate(span.expression, visiting)
        if (part === null) return null
        value += part + span.literal.text
      }
      return value
    }
    return null
  }
  const result = { ast, source, code: chars.join(''), literals, calls, declarations, evaluate }
  sourceCache.set(cacheKey, result)
  return result
}
function declaredArray(detail, symbol) {
  let expression = detail.declarations.get(symbol)
  while (expression && (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isParenthesizedExpression(expression))) expression = expression.expression
  return expression && ts.isArrayLiteralExpression(expression) && expression.elements.every(ts.isStringLiteralLike)
    ? expression.elements.map(item => item.text) : null
}
function anchoredNode(detail, ranges, node) {
  return ranges.some(range => node.getStart(detail.ast) >= range.start && node.end <= range.end)
}
function boundQueryKey(detail, ranges, key) {
  return detail.calls.some(call => {
    if (!anchoredNode(detail, ranges, call)) return false
    const name = ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ts.isIdentifier(call.expression) ? call.expression.text : ''
    const argument = call.arguments[0]
    if (/^(?:get|set|delete|read\w*)$/.test(name) && argument) {
      if (ts.isStringLiteralLike(argument) && argument.text === key) return true
      if (ts.isIdentifier(argument) && detail.evaluate(argument) === key && anchoredNode(detail, ranges, detail.declarations.get(argument.text))) return true
    }
    return name === 'replaceSearchParams' && argument && ts.isObjectLiteralExpression(argument) && argument.properties.some(property => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) && property.name.text === key)
  })
}
function boundMasterSearchKey(detail, ranges, proof) {
  // Explicit bounded adapter: five section values feed this exact map/get template.
  if (proof.kind !== 'dynamic' || proof.source !== 'frontend/apps/richer/src/views/MasterDataView.tsx') return false
  const declaration = detail.declarations.get('MASTER_DATA_SECTIONS')
  if (!declaration || !ts.isArrayLiteralExpression(declaration) || !anchoredNode(detail, ranges, declaration)) return false
  const sections = declaration.elements.flatMap(element => ts.isObjectLiteralExpression(element) ? element.properties.flatMap(property => ts.isPropertyAssignment(property) && property.name.getText(detail.ast) === 'value' && ts.isStringLiteralLike(property.initializer) ? [property.initializer.text] : []) : [])
  const suffix = proof.key.slice('masterSearch.'.length)
  if (!proof.key.startsWith('masterSearch.') || !sections.includes(suffix) || sections.length !== 5) return false
  return detail.calls.some(call => anchoredNode(detail, ranges, call) && call.getText(detail.ast) === 'MASTER_DATA_SECTIONS.map(({ value }) => [value, params.get(`masterSearch.${value}`) ?? ""])')
}
function urlItems(urlState) {
  if (!text(urlState)) return null
  if (urlState.startsWith('#')) return urlState.length > 1 ? [{ location: 'hash', key: 'hash', value: urlState.slice(1) }] : null
  if (urlState.startsWith('pathname=')) return [{ location: 'pathname', key: 'pathname', value: urlState.slice('pathname='.length) }]
  if (urlState.startsWith('?') || urlState.startsWith('/') || !urlState.includes('=')) return null
  const parts = urlState.split('&')
  if (parts.some(part => !part.includes('=') || part.indexOf('=') === 0)) return null
  return [...new URLSearchParams(urlState)].map(([key, value]) => ({ location: 'query', key, value }))
}
function validateBaseline(input) {
  const errors = [], add = (rule, detail) => errors.push(`${rule}: ${detail}`)
  const baselines = input.catalog?.appBaselines
  if (!Array.isArray(baselines)) return ['baseline.apps: appBaselines must be an array']
  const runtime = new Map((input.manifest?.apps ?? []).filter(app => app.runtimeEnabled).map(app => [app.key, app]))
  const keys = baselines.filter(object).map(app => app.app)
  if (keys.length !== runtime.size || new Set(keys).size !== keys.length || keys.some(key => !runtime.has(key)) || [...runtime.keys()].some(key => !keys.includes(key))) add('baseline.apps', 'exact runtime App set required; missing, duplicate or unknown App')
  const source = path => safePath(path) && input.exists(path) && !input.directory(path) ? inspect(path, input.read(path)) : null
  function fields(value, names, prefix, label) {
    for (const name of names) if (!own(value, name)) add(`${prefix}.required`, `${label}.${name}`)
  }
  function entryAndOwner(value, workspace, prefix, label) {
    if (!text(value.owner) || value.owner !== workspace || !input.directory(value.owner)) add(`${prefix}.owner`, `${label}: owner must be ${workspace}`)
    if (!safePath(value.entry) || !value.entry.startsWith(`${workspace}/`) || !input.exists(value.entry) || input.directory(value.entry)) add(`${prefix}.entry`, `${label}: entry must be an existing file in ${workspace}`)
  }
  const ids = new Set()
  for (const baseline of baselines) {
    if (!object(baseline)) { add('baseline.schema', 'App must be an object'); continue }
    fields(baseline, appFields, 'baseline', baseline.app ?? '<unknown>')
    const app = runtime.get(baseline.app)
    if (!app) continue
    entryAndOwner(baseline, app.frontend.workspace, 'baseline', baseline.app)
    for (const key of ['app', 'task', 'disposition', 'runtimeEvidence']) if (!text(baseline[key])) add('baseline.schema', `${baseline.app}.${key} must be non-empty text`)
    for (const key of ['urlState', 'unknowns']) if (!strings(baseline[key])) add('baseline.schema', `${baseline.app}.${key} must be a non-empty string array`)
    const legacy = Object.fromEntries(appFields.filter(key => key !== 'pages').map(key => [key, baseline[key]]))
    if (sha(JSON.stringify(legacy)) !== legacyDigests[baseline.app]) add('baseline.legacy', `${baseline.app}: original baseline information changed; explicit re-audit required`)
    if (baseline.disposition !== dispositions[baseline.app]) add('baseline.disposition', `${baseline.app}: preserve audited disposition`)
    if (!Array.isArray(baseline.pages) || !baseline.pages.length) { add('page.coverage', `${baseline.app}: non-empty pages required`); continue }
    if (baseline.pages.length !== requiredPages[baseline.app]?.length) add('page.coverage', `${baseline.app}: exact audited page inventory required`)
    const urls = new Set()
    for (const page of baseline.pages) {
      if (!object(page)) { add('page.schema', `${baseline.app}: page must be an object`); continue }
      const label = `${baseline.app}/${page.id ?? '<missing-id>'}`
      if (!requiredPages[baseline.app]?.some(([id, urlState]) => page.id === id && page.urlState === urlState)) add('page.coverage', `${label}: unreviewed id or URL; update the audited inventory after source review`)
      fields(page, pageFields, 'page', label)
      for (const key of ['id', 'urlState', 'disposition', 'runtimeEvidence']) if (!text(page[key])) add('page.schema', `${label}.${key} must be non-empty text`)
      if (ids.has(page.id)) add('page.unique', `${label}: duplicate id`)
      ids.add(page.id)
      if (urls.has(page.urlState)) add('page.unique', `${label}: duplicate urlState`)
      urls.add(page.urlState)
      entryAndOwner(page, app.frontend.workspace, 'page', label)
      if (!strings(page.states) || new Set(page.states).size !== page.states?.length || coreStates.some(state => !page.states?.includes(state))) add('page.states', `${label}: unique state array must retain all seven pending verification dimensions`)
      if (page.disposition !== baseline.disposition) add('page.disposition', `${label}: preserve App disposition`)
      if (!['unverified', 'verified'].includes(page.runtimeEvidence)) add('page.runtime', `${label}: runtimeEvidence must be unverified or verified`)
      if (!Array.isArray(page.unknowns) || !page.unknowns.every(text) || page.runtimeEvidence === 'unverified' && !page.unknowns.length) add('page.unknowns', `${label}: unverified requires non-empty unknowns`)
      const evidence = Array.isArray(page.evidence) ? page.evidence : []
      if (!evidence.length) add('page.evidence', `${label}: non-empty evidence required`)
      const evidencePaths = new Set()
      for (const item of evidence) {
        if (!object(item) || !['source', 'test', 'browser'].includes(item.kind) || !safePath(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256 ?? '')) { add('page.evidence', `${label}: kind/path/sha256 required`); continue }
        if (!input.exists(item.path) || input.directory(item.path)) { add('page.evidence', `${label}: missing evidence ${item.path}`); continue }
        if (sha(input.read(item.path)) !== item.sha256) add('page.evidence-sha', `${label}: evidence hash mismatch ${item.path}`)
        if (evidencePaths.has(`${item.kind}:${item.path}`)) add('page.evidence', `${label}: duplicate evidence ${item.path}`)
        evidencePaths.add(`${item.kind}:${item.path}`)
      }
      if (page.runtimeEvidence === 'verified') {
        const artifact = evidence.find(item => object(item) && item.kind === 'browser' && /^[a-f0-9]{40}$/.test(item.revision ?? '') && safePath(item.path) && input.exists(item.path) && !input.directory(item.path) && sha(input.read(item.path)) === item.sha256)
        // Source/test files relabelled as browser artifacts do not establish browser results.
        let receipt
        try { receipt = artifact && JSON.parse(input.read(artifact.path).toString('utf8')) } catch { /* Report an invalid receipt below. */ }
        if (!artifact || !object(receipt) || receipt.testedHead !== artifact.revision || receipt.kind !== 'browser' || !Array.isArray(receipt.cases) || !receipt.cases.length || receipt.cases.some(item => !object(item) || item.passed !== true) || receipt.passed !== true) add('page.runtime-artifact', `${label}: verified requires a revision-bound browser receipt with passing cases`)
      }
      const expected = urlItems(page.urlState)
      if (!expected || expected.some(item => !text(item.value)) || new Set(expected.map(item => `${item.location}:${item.key}`)).size !== expected.length) add('page.url', `${label}: malformed or duplicate URL state`)
      const proofs = Array.isArray(page.urlProof) ? page.urlProof : []
      if (!proofs.length) add('page.url-proof', `${label}: non-empty urlProof required`)
      const identities = auditedIdentities[page.id]?.split(':')
      const evidenceIdentity = sha(JSON.stringify(evidence.map(item => JSON.stringify([item?.kind, item?.path])).sort()))
      const proofIdentity = sha(JSON.stringify(proofs.map(item => JSON.stringify([item?.location, item?.key, item?.value, item?.kind, item?.source, item?.optional ?? false])).sort()))
      if (identities && evidenceIdentity !== identities[0]) add('page.evidence-identity', `${label}: audited evidence kind/path identities changed`)
      if (identities && proofIdentity !== identities[1]) add('page.proof-identity', `${label}: audited URL proof signatures changed`)
      const seen = new Set()
      for (const proof of proofs) {
        if (!object(proof)) { add('page.url-proof', `${label}: proof must be an object`); continue }
        fields(proof, proofFields, 'proof', label)
        if (!['query', 'hash', 'pathname'].includes(proof.location) || !text(proof.key) || !text(proof.value) || !['literal', 'dynamic'].includes(proof.kind) || !strings(proof.anchors) || !text(proof.limits) || own(proof, 'optional') && proof.optional !== true) { add('page.url-proof', `${label}: invalid proof schema`); continue }
        const signature = `${proof.location}:${proof.key}`
        if (seen.has(signature)) add('page.url-proof', `${label}: duplicate proof ${signature}`)
        seen.add(signature)
        const match = expected?.find(item => item.location === proof.location && item.key === proof.key)
        if (match ? match.value !== proof.value : proof.optional !== true) add('page.url-proof', `${label}: proof does not match URL ${signature}=${proof.value}`)
        if (!evidencePaths.has(`source:${proof.source}`)) add('proof.evidence', `${label}: proof source must have hashed source evidence ${proof.source}`)
        const detail = source(proof.source)
        if (!detail) { add('proof.source', `${label}: missing proof source`); continue }
        const ranges = []
        for (const anchor of proof.anchors) {
          const start = detail.code.indexOf(anchor)
          if (start < 0) add('proof.anchor', `${label}: anchor absent from comment-free ${proof.source}: ${anchor.slice(0, 100)}`)
          else ranges.push({ start, end: start + anchor.length })
        }
        const anchored = detail.literals.filter(item => ranges.some(range => item.start >= range.start && item.end <= range.end)).map(item => item.value)
        const templatedKey = boundMasterSearchKey(detail, ranges, proof)
        if (proof.location === 'query' && !anchored.includes(proof.key) && !templatedKey) add('proof.key', `${label}: query key lacks anchored AST string literal or bounded section template ${proof.key}`)
        if (proof.location === 'query' && !boundQueryKey(detail, ranges, proof.key) && !templatedKey) add('proof.binding', `${label}: key lacks anchored URL read/write binding ${proof.key}`)
        if (proof.location === 'hash' && proof.key !== 'hash' || proof.location === 'pathname' && proof.key !== 'pathname') add('proof.key', `${label}: hash/pathname require reserved keys`)
        if (proof.kind === 'literal') {
          let supported = anchored.includes(proof.value)
          if (proof.location === 'pathname') {
            // Restricted static evaluation: local strings, identifiers and template substitutions only.
            for (const expression of detail.declarations.values()) if (ranges.some(range => expression.getStart(detail.ast) >= range.start && expression.end <= range.end) && detail.evaluate(expression) === proof.value) supported = true
          }
          if (!supported) add('proof.value', `${label}: value lacks anchored AST literal or restricted pathname constant ${proof.value}`)
        } else {
          if (!/^:[A-Za-z][A-Za-z0-9_-]*$/.test(proof.value)) add('proof.dynamic', `${label}: dynamic value must be a named :placeholder`)
        }
      }
      for (const item of expected ?? []) if (!proofs.some(proof => object(proof) && proof.location === item.location && proof.key === item.key && proof.value === item.value)) add('page.url-proof', `${label}: missing proof for ${item.location}:${item.key}=${item.value}`)
    }
    for (const [id, urlState, ...counts] of requiredPages[baseline.app] ?? []) {
      const page = baseline.pages.find(page => object(page) && page.id === id && page.urlState === urlState)
      if (!page) { add('page.coverage', `${baseline.app}: missing audited page ${id} (${urlState})`); continue }
      for (const [index, field] of ['evidence', 'urlProof', 'states', 'unknowns'].entries()) if (!Array.isArray(page[field]) || page[field].length < counts[index]) add(`page.minimum-${field}`, `${id}: retain at least ${counts[index]} audited ${field} entries`)
    }
  }
  for (const contract of enumerations) {
    const detail = source(contract.source)
    const values = detail && declaredArray(detail, contract.symbol)
    if (!values || values.length !== contract.count) { add('page.enumeration', `${contract.app}: ${contract.symbol} must be an audited ${contract.count}-member source array`); continue }
    const pages = baselines.find(baseline => object(baseline) && baseline.app === contract.app)?.pages
    for (const value of values) if (!Array.isArray(pages) || !pages.some(page => object(page) && urlItems(page.urlState)?.some(item => item.location === contract.location && item.key === contract.key && item.value === value))) add('page.enumeration', `${contract.app}: missing source-enumerated state ${value}`)
    for (const page of Array.isArray(pages) ? pages : []) for (const item of urlItems(page?.urlState) ?? []) if (item.location === contract.location && item.key === contract.key && !values.includes(item.value)) add('page.enumeration', `${contract.app}: invented source-enumerated state ${item.value}`)
  }
  const detailSource = source('frontend/apps/platform/src/routes/IdManager.tsx')
  if (!detailSource || JSON.stringify(declaredArray(detailSource, 'ACCOUNT_DETAIL_SECTIONS')) !== JSON.stringify(['profile', 'modules', 'business'])) {
    add('page.section-enumeration', 'PassAuth account detail sections must remain the reviewed three URL states')
  }
  return errors
}
function validate(input) {
  const catalogErrors = validateCatalogV2(input.catalog, input)
  const baselineErrors = validateBaseline(input)
  // The original validator returned only this shape error before merging diagnostics.
  if (!Array.isArray(input.catalog?.appBaselines)) return baselineErrors
  return [...catalogErrors, ...baselineErrors]
}

const current = snapshot()
const mutated = mutator => {
  const fixture = { ...current, catalog: structuredClone(current.catalog), manifest: structuredClone(current.manifest) }
  mutator(fixture)
  return fixture
}
const changed = mutator => validate(mutated(mutator))
const changedBaseline = mutator => validateBaseline(mutated(mutator))
const has = (errors, rule) => assert.ok(errors.some(error => error.startsWith(`${rule}:`)), `Expected ${rule}; got:\n${errors.join('\n')}`)
const firstPage = input => input.catalog.appBaselines[0].pages[0]
const pageById = (input, id) => input.catalog.appBaselines.flatMap(app => app.pages).find(page => page.id === id)

test('R1 page catalog v2 declares every audited page archetype and column contract', () => {
  assert.equal(current.catalog.schemaVersion, 2)
  assert.equal(current.catalog.appBaselines.reduce((count, app) => count + app.pages.length, 0), 71)
  for (const app of current.catalog.appBaselines) {
    assert.ok(app.listApplicability, `${app.app}: listApplicability is required`)
    for (const page of app.pages) {
      for (const key of ['archetype', 'surface', 'columns', 'listGroup', 'columnBindings']) {
        assert.ok(Object.hasOwn(page, key), `${page.id}: ${key} is required`)
      }
    }
  }
})

test('App page baselines preserve schema, exact runtime coverage and source-backed URL evidence', () => {
  assert.deepEqual(validate(current), [])
})
test('v2 failure fixtures reject missing fields, invented pages and false non-list applicability', () => {
  has(changed(input => { delete pageById(input, 'folio-catalog').columnBindings }), 'catalog.page-fields')
  has(changed(input => { pageById(input, 'folio-catalog').archetype = 'canvas' }), 'catalog.page-audit')
  has(changed(input => { input.catalog.appBaselines.find(app => app.app === 'folio').listApplicability.status = 'none' }), 'catalog.applicability')
  has(changed(input => { pageById(input, 'folio-catalog').columns.push('made-up-role') }), 'catalog.columns')
})
test('v2 failure fixtures reject omitted or fabricated column semantics and stale source evidence', () => {
  has(changed(input => { pageById(input, 'formdesk.customers').columnBindings.pop() }), 'catalog.binding-audit')
  has(changed(input => { pageById(input, 'stoka-full-matrix-supply_demand_table').columnBindings.find(binding => binding.key === 'currentInventoryQtyTon').semantic = 'amount' }), 'catalog.binding-measure')
  has(changed(input => { pageById(input, 'folio-catalog').columnBindings[0].sourceSha256 = '0'.repeat(64) }), 'catalog.source-sha')
  has(changed(input => { pageById(input, 'seal-assets').surfaceException.reason = '' }), 'catalog.exception')
})
test('v2 failure fixtures reject invalid finite generator keys and classifications', () => {
  has(changed(input => { pageById(input, 'stoka-full-matrix-supply_demand_table').columnBindings.find(binding => binding.table === 'supply-period').key = 'period:{periodKey}:NotReal' }), 'catalog.dynamic-key')
  has(changed(input => { pageById(input, 'folio-catalog').columnBindings.find(binding => binding.variant === 'groups').variant = 'unknown-catalog' }), 'catalog.dynamic-key')
  has(changed(input => { pageById(input, 'folio-history').surface = 'table' }), 'catalog.page-audit')
})
test('source generators reject omitted variants and false labels even if the audit snapshot is edited in step', () => {
  const auditFixture = JSON.parse(readFileSync(resolve(root, 'trada/design-system/test/catalog-v2-audit.json'), 'utf8'))
  const check = (id, mutate) => {
    const catalog = structuredClone(current.catalog), reviewedAudit = structuredClone(auditFixture)
    const page = catalog.appBaselines.flatMap(app => app.pages).find(item => item.id === id)
    mutate(page)
    reviewedAudit.pages[id].bindingCount = page.columnBindings.length
    reviewedAudit.pages[id].bindingDigest = catalogBindingDigest(page.columnBindings)
    has(validateCatalogV2(catalog, { ...current, reviewedAudit }), 'catalog.dynamic-source')
  }
  check('stoka-full-matrix-supply_demand_table', page => { page.columnBindings = page.columnBindings.filter(item => !(item.table === 'supply-base' && item.key === 'warehouseName')) })
  check('folio-catalog', page => { page.columnBindings = page.columnBindings.filter(item => !(item.variant === 'groups' && item.key === '集团类型')) })
  check('folio-catalog', page => { page.columnBindings.find(item => item.variant === 'skus' && item.key === 'net').label = 'net' })
  check('folio-embedded', page => { page.columnBindings.find(item => item.variant === 'groups' && item.key === 'code').label = '编码' })
  check('stoka-plan-analysis', page => { page.columnBindings.find(item => item.table === 'plan-table' && item.key === 'accuracyRatePct').label = '虚构准确率' })
  check('seal-drafts', page => { page.columnBindings = page.columnBindings.filter(item => item.variant !== 'feishu') })
})
test('source containers reject omitted, foreign and entire missing static tables after binding audit is rewritten', () => {
  const audited = JSON.parse(readFileSync(resolve(root, 'trada/design-system/test/catalog-v2-audit.json'), 'utf8'))
  const check = (id, mutate) => {
    const catalog = structuredClone(current.catalog), reviewedAudit = structuredClone(audited)
    const page = catalog.appBaselines.flatMap(app => app.pages).find(item => item.id === id)
    mutate(page, catalog)
    page.columns = [...new Set(page.columnBindings.map(item => item.semantic))]
    reviewedAudit.pages[id].bindingCount = page.columnBindings.length
    reviewedAudit.pages[id].bindingDigest = catalogBindingDigest(page.columnBindings)
    has(validateCatalogV2(catalog, { ...current, reviewedAudit }), 'catalog.static-source')
  }
  check('formdesk.customers', page => {
    assert.equal(page.columnBindings.filter(item => item.key === '主体名称').length, 1)
    page.columnBindings = page.columnBindings.filter(item => item.key !== '主体名称')
  })
  check('formdesk.customers', (page, catalog) => {
    page.columnBindings = structuredClone(catalog.appBaselines.find(app => app.app === 'formdesk').pages
      .find(item => item.id === 'formdesk.service-companies').columnBindings)
  })
  check('formdesk.signing-presets', (page, catalog) => {
    page.columnBindings = [structuredClone(catalog.appBaselines.find(app => app.app === 'formdesk').pages
      .find(item => item.id === 'formdesk.draft').columnBindings[0])]
  })
  check('passauth.permissions', page => {
    page.columnBindings = page.columnBindings.filter(item => item.label !== '用户名')
  })
  check('stoka-settings', page => {
    page.columnBindings = page.columnBindings.filter(item => item.table !== 'feishu-source')
  })
})
test('fixed static source scope rejects a table removed from every page and audit selector', () => {
  const catalog = structuredClone(current.catalog)
  const reviewedAudit = JSON.parse(readFileSync(resolve(root, 'trada/design-system/test/catalog-v2-audit.json'), 'utf8'))
  const source = 'frontend/apps/richer/src/views/ContractsView.tsx'
  for (const id of ['richer-business-current', 'richer-business-full_cycle']) {
    const page = catalog.appBaselines.find(app => app.app === 'richer').pages.find(item => item.id === id)
    page.columnBindings = page.columnBindings.filter(binding => binding.source !== source)
    page.columns = [...new Set(page.columnBindings.map(binding => binding.semantic))]
    const audited = reviewedAudit.pages[id]
    audited.bindingCount = page.columnBindings.length
    audited.bindingDigest = catalogBindingDigest(page.columnBindings)
    audited.staticColumnContainers = audited.staticColumnContainers.filter(selector => selector.source !== source)
  }
  has(validateCatalogV2(catalog, { ...current, reviewedAudit }), 'catalog.static-coverage')
  reviewedAudit.staticSources = reviewedAudit.staticSources.filter(path => path !== source)
  has(validateCatalogV2(catalog, { ...current, reviewedAudit }), 'catalog.static-coverage')
})
test('list surface evidence must resolve from the App route to a real table or list element', () => {
  const reviewedAudit = JSON.parse(readFileSync(resolve(root, 'trada/design-system/test/catalog-v2-audit.json'), 'utf8'))
  reviewedAudit.pages['passauth.permissions'].renderPath = { source:'frontend/apps/folio/src/FolioCatalogTable.tsx', element:'table' }
  has(validateCatalogV2(current.catalog, { ...current, reviewedAudit }), 'catalog.render-path')
  reviewedAudit.pages['passauth.permissions'].renderPath = { source:'frontend/apps/platform/src/components/AccountTable.tsx', element:'table', attribute:'aria-label', value:'不存在的列表' }
  has(validateCatalogV2(current.catalog, { ...current, reviewedAudit }), 'catalog.render-path')
})
test('failure fixtures return explicit errors for missing owner and foreign real entry', () => {
  has(changed(input => { delete firstPage(input).owner }), 'page.owner')
  has(changed(input => { firstPage(input).entry = 'frontend/apps/formdesk/src/App.tsx' }), 'page.entry')
})
test('failure fixtures reject invented view and stale existing evidence SHA even when unverified', () => {
  has(changed(input => { const page = input.catalog.appBaselines.find(item => item.app === 'passauth').pages.find(item => item.urlState === 'view=account'); page.urlState = 'view=invented'; page.urlProof[0].value = 'invented' }), 'proof.value')
  has(changed(input => { firstPage(input).evidence[0].sha256 = '0'.repeat(64) }), 'page.evidence-sha')
})
test('failure fixtures reject removal of each runtime App and duplicate App', () => {
  for (const baseline of current.catalog.appBaselines) has(changed(input => { input.catalog.appBaselines = input.catalog.appBaselines.filter(item => item.app !== baseline.app) }), 'baseline.apps')
  has(changed(input => { input.catalog.appBaselines.push(structuredClone(input.catalog.appBaselines[0])) }), 'baseline.apps')
})
test('failure fixtures reject removal of every required App and page property without crashing', () => {
  for (const key of appFields) has(changed(input => { delete input.catalog.appBaselines[0][key] }), 'baseline.required')
  for (const key of pageFields) has(changed(input => { delete firstPage(input)[key] }), 'page.required')
})
test('failure fixtures reject fabricated runtime verification and empty unknowns', () => {
  has(changed(input => { firstPage(input).runtimeEvidence = 'verified' }), 'page.runtime-artifact')
  has(changed(input => { firstPage(input).unknowns = [] }), 'page.unknowns')
})
test('failure fixtures reject missing proof, evidence and states with specific diagnostics', () => {
  has(changed(input => { firstPage(input).urlProof = [] }), 'page.url-proof')
  has(changed(input => { firstPage(input).evidence = [] }), 'page.evidence')
  has(changed(input => { firstPage(input).states = [] }), 'page.states')
  for (const state of coreStates) has(changed(input => { firstPage(input).states = firstPage(input).states.filter(item => item !== state) }), 'page.states')
  for (const key of proofFields) has(changed(input => { delete firstPage(input).urlProof[0][key] }), 'proof.required')
})
test('failure fixtures reject removal of independently source-enumerated states', () => {
  for (const contract of enumerations) {
    const values = declaredArray(inspect(contract.source, current.read(contract.source)), contract.symbol)
    for (const value of values ?? []) has(changed(input => {
      const baseline = input.catalog.appBaselines.find(item => item.app === contract.app)
      baseline.pages = baseline.pages.filter(page => !urlItems(page.urlState)?.some(item => item.location === contract.location && item.key === contract.key && item.value === value))
    }), 'page.enumeration')
  }
})
test('failure fixtures reject deletion of every audited page, evidence item and URL proof item', () => {
  for (const baseline of current.catalog.appBaselines) for (const page of baseline.pages) {
    const find = input => input.catalog.appBaselines.find(item => item.app === baseline.app).pages.find(item => item.id === page.id)
    has(changedBaseline(input => { const app = input.catalog.appBaselines.find(item => item.app === baseline.app); app.pages = app.pages.filter(item => item.id !== page.id) }), 'page.coverage')
    for (const index of page.evidence.keys()) has(changedBaseline(input => { find(input).evidence.splice(index, 1) }), 'page.evidence-identity')
    for (const index of page.urlProof.keys()) has(changedBaseline(input => { find(input).urlProof.splice(index, 1) }), 'page.proof-identity')
    for (const index of page.states.keys()) has(changedBaseline(input => { find(input).states.splice(index, 1) }), 'page.minimum-states')
  }
})
test('failure fixtures reject wrong property types with named errors rather than TypeError', () => {
  for (const key of ['urlState', 'states', 'unknowns', 'evidence', 'urlProof']) {
    const rule = { urlState: 'page.schema', states: 'page.states', unknowns: 'page.unknowns', evidence: 'page.evidence', urlProof: 'page.url-proof' }[key]
    for (const value of [null, 42, {}]) has(changed(input => { firstPage(input)[key] = value }), rule)
  }
  for (const key of ['kind', 'path', 'sha256']) has(changed(input => { delete firstPage(input).evidence[0][key] }), 'page.evidence')
})
test('failure fixtures reject optional-proof substitution and fabricated pages made from unrelated literals', () => {
  has(changed(input => {
    const proof = firstPage(input).urlProof.find(item => item.key === 'next')
    proof.kind = 'literal'
    proof.value = 'next'
  }), 'page.proof-identity')
  has(changed(input => { delete firstPage(input).urlProof.find(item => item.key === 'next').optional }), 'page.proof-identity')
  has(changed(input => {
    const page = input.catalog.appBaselines.find(item => item.app === 'richer').pages.find(item => item.id === 'richer-business-current')
    page.urlProof.find(item => item.optional && item.key === 'tab').value = ':inventedTab'
  }), 'page.proof-identity')
  const fabricatedErrors = changed(input => {
    const baseline = input.catalog.appBaselines.find(item => item.app === 'expenses')
    const fabricated = structuredClone(baseline.pages.find(item => item.id === 'expenses-workbench'))
    const viewProof = fabricated.urlProof.find(item => item.key === 'view')
    const batchProof = fabricated.urlProof.find(item => item.key === 'batch')
    assert.equal(viewProof.source, batchProof.source)
    const anchors = [...viewProof.anchors, ...batchProof.anchors]
    for (const anchor of anchors) assert.ok(input.read(viewProof.source).toString('utf8').includes(anchor))
    fabricated.id = 'expenses-invented-batch-page'
    fabricated.urlState = 'view=batch'
    fabricated.urlProof = [{ ...viewProof, value: 'batch', anchors }]
    baseline.pages.push(fabricated)
  })
  has(fabricatedErrors, 'page.coverage')
  assert.ok(fabricatedErrors.every(error => error.startsWith('page.coverage:') || error.startsWith('catalog.page-audit:') || error.startsWith('catalog.page-count:')), fabricatedErrors.join('\n'))
  has(changed(input => {
    const page = input.catalog.appBaselines.find(item => item.app === 'passauth').pages.find(item => item.id === 'passauth.account')
    page.urlProof[0].anchors = ["const PASSAUTH_VIEWS: PassAuthView[] = ['account', 'permissions', 'permission-debug', 'feishu']", "'view'"]
  }), 'proof.binding')
})
test('failure fixtures reject comment-only anchors and mismatched URL/proof pairs', () => {
  has(changed(input => {
    const page = firstPage(input), proof = page.urlProof[0], path = proof.source, original = input.read
    const contents = Buffer.from(`${original(path).toString('utf8')}\n// catalogFakeAnchor('/trada/login')\n`)
    input.read = candidate => candidate === path ? contents : original(candidate)
    page.evidence.find(item => item.path === path).sha256 = sha(contents)
    proof.anchors = ["catalogFakeAnchor('/trada/login')"]
  }), 'proof.anchor')
  has(changed(input => { firstPage(input).urlProof[0].value = '/trada/not-login' }), 'page.url-proof')
})
test('extra object properties are permitted without weakening required baseline information', () => {
  assert.deepEqual(changed(input => {
    input.catalog.appBaselines[0].auditNotes = 'Additional metadata is allowed.'
    firstPage(input).auditNotes = { scope: 'source inventory' }
    firstPage(input).urlProof[0].auditNotes = 'Additional metadata is allowed.'
  }), [])
})
