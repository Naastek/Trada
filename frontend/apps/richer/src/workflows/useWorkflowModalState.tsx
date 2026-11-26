import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport';
import { Button } from "@trada/ui/controls";
import { Field,SelectField } from "@trada/ui/form";
import { useConfirmDialog } from "@trada/ui/surfaces";
import { Plus,Trash2 } from "lucide-react";
import { useEffect,useRef,useState } from "react";
import { ApiError,fileToBase64,richerApi,type Bootstrap,type BusinessPortfolio,type Category,type ContractLineInput,type ContractRecognition,type Currency,type CustomerGroup,type DuplicateContractLookupResult,type FolioReferenceSnapshot,type LegalContract,type LinkedType,type OwnEntity,type Party,type Product,type RecognitionDocumentType,type TradeDeal } from "../api";
import { useDeleteResolution } from "../deleteContext";
import type { FolioCreateRole } from "../FolioCreateModal";
import { type RicherBindingTable } from "../folioNavigation";
import { folioReferenceLabel } from '../folioReferenceLabel';
import { notify } from "../toast";
import { useInputDraft } from "../useInputDraft";
import { restoreWorkflowForm,workflowDraftContext,workflowDraftFields,workflowDraftSubmitAction } from "../workflowDraftState";
import { type Selection } from "../workflowTypes";
import { TRADE_TYPE_PRESETS, dealBusinessPath,dealDisplayName,dealProjectName,errorMessage,formatAmount,labelOfDeal,labelOfExecution,productDisplayName } from "../workspaceModel";
import { CONTRACT_RECOGNITION_FIELD_LABELS,CONTRACT_RECOGNITION_FORM_FIELDS,MAX_CONTRACT_RECOGNITION_FILE_BYTES,ORDER_RECOGNITION_FORM_FIELDS,PRICE_OPTIONS,RECOGNITION_DOCUMENT_TYPE_LABELS,STANDARD_TAX_RATE_OPTIONS,TAX_OPTIONS,TRADE_TERM_OPTIONS,computeContractLineSubtotal,computeContractLinesTaxSummary,emptyWorkflowForm,folioOptionSelection,hasPerProductCommercialTerms,paymentTermsLabel,recognitionDocumentKind,tradeTermToPriceBasis,type FolioSelection } from "./workflowModalModel";

export type EditableContractLine = {
  id?: string;
  productId: string;
  quantity: string;
  quantityUnit: string;
  unitWeightKg: string;
  pricingMode: "unit_price" | "total_amount";
  unitPrice: string;
  totalAmount: string;
  taxRate: string;
  taxBasis: string;
  tradeTerm: string;
  priceBasis: string;
  paymentDays: string;
  validFrom: string;
  validTo: string;
  changeReason: string;
};

function createEmptyContractLine(productId = "", overrides?: Partial<EditableContractLine>): EditableContractLine {
  return {
    productId,
    quantity: "",
    quantityUnit: "吨",
    unitWeightKg: "",
    pricingMode: "unit_price",
    unitPrice: "",
    totalAmount: "",
    taxRate: "13",
    taxBasis: "",
    tradeTerm: "",
    priceBasis: "",
    paymentDays: "",
    validFrom: "",
    validTo: "",
    changeReason: "",
    ...overrides,
  };
}

function consensusLineValue<T>(values: Array<T | null | undefined>): T | undefined {
  if (!values.length) return undefined;
  const first = values[0];
  if (first === null || first === undefined) return undefined;
  return values.every((value) => value === first) ? first : undefined;
}

export function useWorkflowModalState({
  boot,
  selection,
  onClose,
  onSaved,
  onOpenContract,
  onDraftPersisted,
  onContractRegistered,
  onBusinessPortfolioCreated,
  onDealCreated,
  onSwitchContractDirection,
}: {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onSaved: (message: string, tone?: "success" | "error") => void;
  onOpenContract?: (contract: LegalContract) => void;
  onContractRegistered?: (draft: import("../inputDraftApi").InputDraft) => void;
  onBusinessPortfolioCreated?: (portfolio: BusinessPortfolio) => void;
  onDealCreated?: (deal: TradeDeal) => void;
  onDraftPersisted: (id: string) => void;
  onSwitchContractDirection: (direction: "purchase" | "sale") => void;
}) {
  const openDelete = useDeleteResolution();
  const [formReady, setFormReady] = useState(false);
  const [pendingAttachmentCount, setPendingAttachmentCount] = useState(0);
  const lastRecognizedDraftAttachment = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedbackAction, setFeedbackAction] = useState("complete");
  const [inlineSaving, setInlineSaving] = useState(false);
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [contractFiles, setContractFiles] = useState<Record<"purchase" | "sale", File | null>>({ purchase: null, sale: null });
  const [contractDocumentTypes, setContractDocumentTypes] = useState<Record<"purchase" | "sale", RecognitionDocumentType>>({ purchase: "contract", sale: "contract" });
  const [, setContractDrafts] = useState<Record<"purchase" | "sale", Record<string, string>>>({ purchase: emptyWorkflowForm(), sale: emptyWorkflowForm() });
  const [contractProductIds, setContractProductIds] = useState<Record<"purchase" | "sale", string[]>>({ purchase: [], sale: [] });
  const [contractProductLines, setContractProductLines] = useState<Record<"purchase" | "sale", EditableContractLine[]>>({ purchase: [createEmptyContractLine()], sale: [createEmptyContractLine()] });
  const [sharedContractDealId, setSharedContractDealId] = useState("");
  const [contractSaveStatus, setContractSaveStatus] = useState<Record<"purchase" | "sale", "idle" | "saved" | "saved_missing_attachment" | "saving">>({ purchase: "idle", sale: "idle" });
  const recognitionRequestIdRef = useRef(0);
  const recognitionAbortRef = useRef<AbortController | null>(null);
  const autoRecognizeSkipRef = useRef(0);
  const recognizeContractRef = useRef<(sourceFile?: File | null, targetAttachmentId?: string, options?: { background?: boolean }) => Promise<void>>(async () => undefined);
  const recognizeExecutionOrderRef = useRef<(sourceFile?: File | null) => Promise<void>>(async () => undefined);
  const [recognizing, setRecognizing] = useState(false);
  const [aiPopoverOpen, setAiPopoverOpen] = useState(false);
  const [recognitionError, setRecognitionError] = useState("");
  const [contractRecognition, setContractRecognition] = useState<ContractRecognition | null>(null);
  const [duplicateContract, setDuplicateContract] = useState<DuplicateContractLookupResult | null>(null);
  const [nextFolioCode, setNextFolioCode] = useState<string>(() => {
    let maxSeq = 0;
    for (const c of boot.legalContracts) {
      for (const candidate of [c.folioCode, c.contractNumber]) {
        const match = candidate ? /^FC-(\d+)$/.exec(candidate.trim()) : null;
        if (match) maxSeq = Math.max(maxSeq, Number.parseInt(match[1]!, 10));
      }
    }
    return `FC-${String(maxSeq + 1).padStart(6, "0")}`;
  });
  const [contractLineRows, setContractLineRows] = useState<EditableContractLine[]>([]);
  const [executionOrderFile, setExecutionOrderFile] = useState<File | null>(null);
  const [executionOrderDirection, setExecutionOrderDirection] = useState<"purchase" | "sale">("sale");
  const [executionOrderRecognition, setExecutionOrderRecognition] = useState<ContractRecognition | null>(null);
  const [executionOrderAppliedFields, setExecutionOrderAppliedFields] = useState<Set<keyof typeof ORDER_RECOGNITION_FORM_FIELDS>>(() => new Set());
  const [recognitionApplied, setRecognitionApplied] = useState(false);
  const [recognitionAppliedFields, setRecognitionAppliedFields] = useState<Set<keyof ContractRecognition["fields"]>>(() => new Set());
  const [recognitionFieldValues, setRecognitionFieldValues] = useState<Partial<Record<keyof ContractRecognition["fields"], string>>>({});
  const [recognitionDirectCosts, setRecognitionDirectCosts] = useState<Array<{ label: string; amount: string }>>([]);
  const [recognitionIdentityTargets, setRecognitionIdentityTargets] = useState<Record<"first" | "second", "ownEntity" | "party">>({ first: "ownEntity", second: "party" });
  const [recognitionIdentitySelections, setRecognitionIdentitySelections] = useState<Record<"first" | "second", string>>({ first: "", second: "" });
  const [form, setForm] = useState<Record<string, string>>(emptyWorkflowForm);
  const [draftFolioReferences, setDraftFolioReferences] = useState<FolioReferenceSnapshot[] | undefined>();
  const [selectedExecutionIds, setSelectedExecutionIds] = useState<string[]>(
    [],
  );
  const [selectedGroupContractIds, setSelectedGroupContractIds] = useState<string[]>([]);
  const [groupContractSearch, setGroupContractSearch] = useState("");
  const [groupContractDirection, setGroupContractDirection] = useState<"all" | "purchase" | "sale">("all");
  const [categories, setCategories] = useState<Category[]>(boot.categories);
  const [products, setProducts] = useState<Product[]>(boot.products);
  const [parties, setParties] = useState<Party[]>(boot.parties);
  const [ownEntities, setOwnEntities] = useState<OwnEntity[]>(boot.ownEntities);
  const [customerGroups, setCustomerGroups] = useState<CustomerGroup[]>(boot.customerGroups);
  const [businessPortfolios, setBusinessPortfolios] = useState<BusinessPortfolio[]>(boot.businessPortfolios);
  const [deals, setDeals] = useState<TradeDeal[]>(boot.deals);
  const [creatingBusinessPortfolio, setCreatingBusinessPortfolio] = useState(false);
  const [creatingDeal, setCreatingDeal] = useState(false);

  const [folioBinding, setFolioBinding] = useState<{
    table: RicherBindingTable;
    generation: number;
    fixedConfiguration?: { roles?: Party["roles"]; customerGroupId?: string };
    initialSelection?: FolioSelection;
    onBound: (sourceId: string) => Promise<void>;
  } | null>(null);
  const [folioCreate, setFolioCreate] = useState<{
    table: RicherBindingTable;
    role?: FolioCreateRole;
    title?: string;
    onCreated: (sourceId: string) => Promise<void>;
  } | null>(null);
  const folioBindingGeneration = useRef(0);
  const folioBindingScope = `${selection.kind ?? "none"}:${selection.inputDraftId ?? "new"}:${selection.contractDirection ?? ""}:${selection.contract?.id ?? selection.deal?.id ?? selection.party?.id ?? selection.ownEntity?.id ?? selection.product?.id ?? ""}`;
  const [addingCategory, setAddingCategory] = useState(false);
  const [addingTaxRate, setAddingTaxRate] = useState<"purchase" | "sale" | null>(null);
  const [addingQuantityUnit, setAddingQuantityUnit] = useState(false);
  const [newQuantityUnit, setNewQuantityUnit] = useState("");
  const [showContractValidation, setShowContractValidation] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [newTaxRate, setNewTaxRate] = useState("");
  const { confirm, confirmDialog } = useConfirmDialog();
  useEffect(() => {
    setOwnEntities(boot.ownEntities);
  }, [boot.ownEntities]);
  useEffect(() => {
    setCustomerGroups(boot.customerGroups);
  }, [boot.customerGroups]);
  useEffect(() => {
    setBusinessPortfolios(boot.businessPortfolios);
  }, [boot.businessPortfolios]);
  useEffect(() => {
    setDeals(boot.deals);
  }, [boot.deals]);
  useEffect(() => {
    // A modal instance may remain mounted while the parent switches to a
    // different workflow. Do not let an old Folio request populate it.
    folioBindingGeneration.current += 1;
    setFolioBinding(null);
    setInlineSaving(false);
  }, [folioBindingScope]);

  useEffect(() => {
    autoRecognizeSkipRef.current = 2;
    recognitionAbortRef.current?.abort();
    recognitionAbortRef.current = null;
    recognitionRequestIdRef.current += 1;
    setError("");
    setFile(null);
    setContractFiles({ purchase: null, sale: null });
    setContractDocumentTypes({ purchase: "contract", sale: "contract" });
    setSharedContractDealId(selection.deal?.id ?? "");
    setContractSaveStatus({ purchase: "idle", sale: "idle" });
    setShowContractValidation(false);
    setRecognizing(false);
    setAiPopoverOpen(false);
    setRecognitionError("");
    setContractRecognition(null);
    setDuplicateContract(null);
    setExecutionOrderFile(null);
    setExecutionOrderDirection("sale");
    setExecutionOrderRecognition(null);
    setExecutionOrderAppliedFields(new Set());
    setRecognitionApplied(false);
    setRecognitionFieldValues({});
    setRecognitionDirectCosts([]);
    setRecognitionIdentityTargets({ first: "ownEntity", second: "party" });
    setRecognitionIdentitySelections({ first: "", second: "" });
    const next = emptyWorkflowForm();
    if (selection.deal) {
      const rawTradeType = selection.deal.tradeType?.trim() ?? "";
      const isPreset = (TRADE_TYPE_PRESETS as readonly string[]).includes(rawTradeType);
      Object.assign(next, {
        dealId: selection.deal.id,
        name: selection.deal.name?.trim() || dealProjectName(selection.deal),
        tradeType: !rawTradeType ? "" : isPreset ? rawTradeType : "__custom__",
        tradeTypeCustom: !rawTradeType || isPreset ? "" : rawTradeType,
        customerGroupId: selection.deal.customerGroupId ?? "",
        businessPortfolioId: selection.deal.businessPortfolioId ?? "",
        productId: selection.deal.productId ?? "",
        ownerAuthUserId: selection.deal.ownerAuthUserId,
      });
    }
    if (selection.kind === "deal") {
      const initIds = selection.initialContractIds ?? [];
      setSelectedGroupContractIds(initIds);
      setGroupContractSearch("");
      setGroupContractDirection("all");
      if (initIds.length > 0 && !next.customerGroupId) {
        const selectedContracts = initIds
          .map((id) => boot.legalContracts.find((c) => c.id === id))
          .filter((c): c is LegalContract => Boolean(c));
        const ordered = [
          ...selectedContracts.filter((c) => c.direction === "sale"),
          ...selectedContracts.filter((c) => c.direction !== "sale"),
        ];
        const inferredGroup = ordered
          .map((c) => boot.parties.find((p) => p.id === c.partyId)?.customerGroupId ?? (c.dealId ? boot.deals.find((d) => d.id === c.dealId)?.customerGroupId : null))
          .find((groupId): groupId is string => Boolean(groupId));
        if (inferredGroup) next.customerGroupId = inferredGroup;
      }
    } else if (selection.kind === "dealEdit" && selection.deal) {
      setSelectedGroupContractIds(boot.legalContracts.filter((c) => c.dealId === selection.deal!.id).map((c) => c.id));
      setGroupContractSearch("");
      setGroupContractDirection("all");
    } else {
      setSelectedGroupContractIds([]);
    }
    if (selection.kind === "contractGroupAssign" && selection.contract) {
      next.dealId = selection.contract.dealId ?? "";
    }
    if (selection.kind === "deal" && selection.businessPortfolio) {
      next.customerGroupId = selection.businessPortfolio.customerGroupId;
      next.businessPortfolioId = selection.businessPortfolio.id;
    }
    if (selection.kind === "legalContract" && !selection.deal) next.contractDealMode = "existing";
    if (selection.contractDirection) Object.assign(next, { contractDirection: selection.contractDirection });
    if (selection.ownEntity) Object.assign(next, { name: selection.ownEntity.name, shortName: selection.ownEntity.shortName ?? "", taxId: selection.ownEntity.taxId ?? "", masterStatus: selection.ownEntity.status });
    if (selection.category) Object.assign(next, { category: selection.category.name, masterStatus: selection.category.status });
    if (selection.product) Object.assign(next, { productCode: selection.product.code, productName: selection.product.name, productCategoryId: selection.product.categoryId, specification: selection.product.specification ?? "", masterStatus: selection.product.status });
    if (selection.contract) {
      const initialPerProduct = hasPerProductCommercialTerms(selection.contract.lines);
      const firstLine = selection.contract.lines?.[0];
      Object.assign(next, {
        contractTitle: selection.contract.title ?? "",
        documentNature: selection.contract.documentNature ?? (selection.contract.contractStructure === "framework" ? "framework" : "formal"),
        tradeTerm: selection.contract.tradeTerm ?? firstLine?.tradeTerm ?? "",
        contractNumber: selection.contract.contractNumber,
        ownEntityId: selection.contract.ownEntityId ?? "",
        contractPartyId: selection.contract.partyId,
        currency: selection.contract.currency ?? "CNY",
        quantity: selection.contract.quantity ?? "",
        quantityUnit: selection.contract.quantityUnit ?? "",
        pricingMode: selection.contract.pricingMode,
        unitPrice: selection.contract.unitPrice ?? "",
        totalAmount: selection.contract.totalAmount ?? "",
        taxBasis: selection.contract.taxBasis ?? firstLine?.taxBasis ?? "tax_inclusive",
        taxRate: selection.contract.taxRate ?? "13",
        priceBasis: selection.contract.priceBasis ?? firstLine?.priceBasis ?? "delivered",
        paymentDays: selection.contract.paymentDays !== null && selection.contract.paymentDays !== undefined
          ? String(selection.contract.paymentDays)
          : firstLine?.paymentDays !== null && firstLine?.paymentDays !== undefined
            ? String(firstLine.paymentDays)
            : "",
        start: selection.contract.executionStartDate ?? "",
        end: selection.contract.executionEndDate ?? "",
        directCosts: (selection.contract.directCosts ?? []).map((cost) => `${cost.label}=${cost.amount}`).join("\n"),
        contractDirection: selection.contract.direction,
        signedDate: selection.contract.signedDate ?? "",
        effectiveDate: selection.contract.effectiveDate ?? selection.contract.executionStartDate ?? "",
        expiryDate: selection.contract.expiryDate ?? selection.contract.executionEndDate ?? "",
        dealId: selection.contract.dealId ?? "",
        commercialTermsMode: selection.contract.contractStructure === "framework" ? "framework" : "priced",
        commercialTermsScope: initialPerProduct ? "per_product" : "unified",
        revisionDocumentKind: selection.contract.contractStructure === "framework" ? "addendum" : "main_contract",
      });
    }
    if (selection.kind === "contractLines" && selection.contract) {
      const today = new Date().toISOString().slice(0, 10);
      const existingLines = selection.contract.lines ?? [];
      if (selection.contract.status === "draft" && existingLines.length > 0) {
        setContractLineRows(existingLines.map((line) => ({
          id: line.id,
          productId: line.productId,
          quantity: line.quantity ?? "",
          quantityUnit: line.quantityUnit ?? selection.contract?.quantityUnit ?? "箱",
          unitWeightKg: line.unitWeightKg ?? "",
          pricingMode: line.pricingMode,
          unitPrice: line.unitPrice ?? "",
          totalAmount: line.totalAmount ?? "",
          taxRate: line.taxRate ?? selection.contract?.taxRate ?? "13",
          taxBasis: line.taxBasis ?? "",
          tradeTerm: line.tradeTerm ?? "",
          priceBasis: line.priceBasis ?? "",
          paymentDays: line.paymentDays != null ? String(line.paymentDays) : "",
          validFrom: line.validFrom ?? "",
          validTo: line.validTo ?? "",
          changeReason: line.changeReason ?? "",
        })));
      } else {
        const productIds = selection.contract.productIds?.length ? selection.contract.productIds : [""];
        setContractLineRows(productIds.map((pid) => {
          const latest = [...existingLines].reverse().find((line) => line.productId === pid);
          return {
            productId: pid,
            quantity: latest?.quantity ?? selection.contract?.quantity ?? "",
            quantityUnit: latest?.quantityUnit ?? selection.contract?.quantityUnit ?? "箱",
            unitWeightKg: latest?.unitWeightKg ?? "",
            pricingMode: latest?.pricingMode ?? "unit_price",
            unitPrice: latest?.unitPrice ?? "",
            totalAmount: latest?.totalAmount ?? "",
            taxRate: latest?.taxRate ?? selection.contract?.taxRate ?? "13",
            taxBasis: latest?.taxBasis ?? "",
            tradeTerm: latest?.tradeTerm ?? "",
            priceBasis: latest?.priceBasis ?? "",
            paymentDays: latest?.paymentDays != null ? String(latest.paymentDays) : "",
            validFrom: today,
            validTo: "",
            changeReason: "",
          };
        }));
      }
    } else {
      setContractLineRows([]);
    }
    if (selection.kind === "execution" && selection.contract) {
      const key = selection.contract.direction === "purchase" ? "purchaseContractId" : "saleContractId";
      next[key] = selection.contract.id;
    }
    if (selection.kind === "executionBasis" && selection.contract) Object.assign(next, { basisNumber: "", basisSourceType: "quotation", basisPurpose: selection.executionBasis ? "price_change" : "independent", targetBasisId: selection.executionBasis?.id ?? "", priceStartDate: "", priceEndDate: selection.executionBasis?.validTo ?? selection.contract.executionEndDate ?? "", basisSaveMode: "completed" });
    if (selection.kind === "contractAmount" && selection.contract) Object.assign(next, { financialEffect: selection.contract.direction === "sale" ? "increase_receivable" : "increase_payable", currency: selection.contract.currency ?? "CNY", occurredOn: "", legalEventId: (selection.contract.legalEvents ?? []).at(-1)?.id ?? "" });
    if (selection.kind === "otherCost") {
      if (selection.contractLink) {
        const saleContract = boot.legalContracts.find((contract) => contract.id === selection.contractLink?.saleContractId);
        Object.assign(next, { dealId: selection.contractLink.dealId, name: "", currency: saleContract?.currency ?? "CNY", occurredOn: new Date().toISOString().slice(0, 10), periodStart: saleContract?.executionStartDate ?? "", periodEnd: saleContract?.executionEndDate ?? "" });
      } else if (selection.contract) {
        Object.assign(next, { dealId: selection.contract.dealId ?? "", name: "", currency: selection.contract.currency ?? "CNY", occurredOn: new Date().toISOString().slice(0, 10), periodStart: selection.contract.executionStartDate ?? "", periodEnd: selection.contract.executionEndDate ?? "" });
      } else if (selection.deal) {
        Object.assign(next, { dealId: selection.deal.id, name: "", currency: selection.deal.currency ?? "CNY", occurredOn: new Date().toISOString().slice(0, 10) });
      }
    }
    if (selection.kind === "otherCostReconcile" && selection.otherCost) Object.assign(next, { amount: selection.otherCost.effectiveAmount, occurredOn: new Date().toISOString().slice(0, 10), expectedPaymentDate: selection.otherCost.expectedPaymentDate ?? "" });
    if (selection.kind === "contractRevision" && selection.contract) {
      if (selection.document) Object.assign(next, { amendmentType: "administrative", revisionDocumentKind: "main_contract" });
      const documentType: RecognitionDocumentType = selection.contract.contractStructure === "framework" ? "quotation" : "contract";
      setContractDocumentTypes((current) => ({ ...current, [selection.contract!.direction]: documentType }));
    }
    if (selection.kind === "document" && selection.contract) Object.assign(next, { linkedType: "legal_contract", linkedId: selection.contract.id });
    if (selection.kind === "document" && selection.period) Object.assign(next, { linkedType: "settlement_period", linkedId: selection.period.id });
    if (selection.kind === "document" && selection.deal) Object.assign(next, { linkedType: "trade_deal", linkedId: selection.deal.id });
    setDraftFolioReferences(undefined);
    setForm(next);
    setContractDrafts({ purchase: { ...next, dealId: selection.deal?.id ?? "", contractDirection: "purchase" }, sale: { ...next, dealId: selection.deal?.id ?? "", contractDirection: "sale" } });
    const contractDealProductId = selection.contract
      ? boot.deals.find((deal) => deal.id === selection.contract?.dealId)?.productId
      : undefined;
    const defaultProductIds = selection.contract?.productIds?.length
      ? selection.contract.productIds
      : selection.deal?.productId
        ? [selection.deal.productId]
        : contractDealProductId
          ? [contractDealProductId]
          : [""];
    setContractProductIds({ purchase: [...defaultProductIds], sale: [...defaultProductIds] });
    const initialLines: EditableContractLine[] = selection.contract?.lines?.length
      ? selection.contract.lines.map((line) => createEmptyContractLine(line.productId, {
        id: line.id,
        quantity: line.quantity ?? "",
        quantityUnit: line.quantityUnit ?? selection.contract?.quantityUnit ?? "吨",
        unitWeightKg: line.unitWeightKg ?? "",
        pricingMode: line.pricingMode,
        unitPrice: line.unitPrice ?? "",
        totalAmount: line.totalAmount ?? "",
        taxRate: line.taxRate ?? selection.contract?.taxRate ?? "13",
        taxBasis: line.taxBasis ?? "",
        tradeTerm: line.tradeTerm ?? "",
        priceBasis: line.priceBasis ?? "",
        paymentDays: line.paymentDays != null ? String(line.paymentDays) : "",
        validFrom: line.validFrom ?? "",
        validTo: line.validTo ?? "",
        changeReason: line.changeReason ?? "",
      }))
      : defaultProductIds.map((pid, idx) => createEmptyContractLine(pid, idx === 0 && selection.contract ? {
        quantity: selection.contract.quantity ?? "",
        quantityUnit: selection.contract.quantityUnit ?? "吨",
        pricingMode: selection.contract.pricingMode,
        unitPrice: selection.contract.unitPrice ?? "",
        totalAmount: selection.contract.totalAmount ?? "",
        taxRate: selection.contract.taxRate ?? "13",
      } : undefined));
    setContractProductLines({ purchase: initialLines.map((row) => ({ ...row })), sale: initialLines.map((row) => ({ ...row })) });
    setSelectedExecutionIds([]);
    setProducts(boot.products);
    setCategories(boot.categories);
    setParties(boot.parties);
    setAddingCategory(false);
    setAddingTaxRate(null);
    setAddingQuantityUnit(false);
    setCreatingBusinessPortfolio(false);
    setCreatingDeal(false);
    setNewQuantityUnit("");
    setNewCategory("");
    setNewTaxRate("");
    setFormReady(true);
  // Shared-directory refreshes must not initialize an open workflow again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection.kind, selection.contractDirection, selection.period, selection.deal, selection.party, selection.customerGroup, selection.businessPortfolio, selection.ownEntity, selection.category, selection.product, selection.contract, selection.contractLink, selection.executionBasis, selection.otherCost, selection.document]);
  useEffect(() => { setProducts(boot.products); }, [boot.products]);
  useEffect(() => { setParties(boot.parties); }, [boot.parties]);
  useEffect(() => { setCategories(boot.categories); }, [boot.categories]);
  useEffect(() => {
    if (selection.kind !== "legalContract" && selection.kind !== "contractRevision") return;
    if (selection.contract?.folioCode) return;
    let maxSeq = 0;
    for (const c of boot.legalContracts) {
      for (const candidate of [c.folioCode, c.contractNumber]) {
        const match = candidate ? /^FC-(\d+)$/.exec(candidate.trim()) : null;
        if (match) maxSeq = Math.max(maxSeq, Number.parseInt(match[1]!, 10));
      }
    }
    const fallbackCode = `FC-${String(maxSeq + 1).padStart(6, "0")}`;
    setNextFolioCode(fallbackCode);
    const controller = new AbortController();
    void richerApi.nextFolioContractCode(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted && res?.nextCode) setNextFolioCode(res.nextCode);
      })
      .catch(() => {
        // Fallback to local max + 1 when endpoint is unavailable in isolated tests.
      });
    return () => controller.abort();
  }, [selection.kind, selection.contract?.id, selection.contract?.folioCode, boot.legalContracts]);
  const displayFolioCode = selection.contract?.folioCode || nextFolioCode;
  const draftContext = workflowDraftContext(selection, form, selectedExecutionIds.map(id => boot.executions.find(row => row.id === id)?.dealId ?? ""));
  const draftEnabled = Boolean(draftContext.formKind) && formReady;
  const draftDirection = form.contractDirection === "sale" ? "sale" : "purchase";
  const usesLineEditor = selection.kind === "legalContract" || (selection.kind === "contractRevision" && selection.contract?.status === "draft" && !selection.document);
  const draftFields = workflowDraftFields({
    selection, form, productIds: contractProductIds[draftDirection],
    selectedGroupContractIds: (selection.kind === "deal" || selection.kind === "dealEdit") ? selectedGroupContractIds : undefined,
    ...(usesLineEditor ? {
      contractLines: contractProductLines[draftDirection].map((line) => ({
        ...(line.id ? { id: line.id } : {}),
        productId: line.productId,
        quantity: line.quantity,
        quantityUnit: line.quantityUnit,
        unitWeightKg: line.unitWeightKg,
        pricingMode: line.pricingMode,
        unitPrice: line.unitPrice,
        totalAmount: line.totalAmount,
        taxRate: line.taxRate,
        taxBasis: line.taxBasis,
        tradeTerm: line.tradeTerm,
        priceBasis: line.priceBasis,
        paymentDays: line.paymentDays,
        validFrom: line.validFrom,
        validTo: line.validTo,
        changeReason: line.changeReason,
      })),
    } : {}),
    selectedExecutionIds, executionOrderDirection, documentType: contractDocumentTypes[draftDirection],
    recognizedFields: recognitionFieldValues as Record<string, string>, recognitionAppliedFields: [...recognitionAppliedFields],
    embeddedMasterData: [
      { kind: "category", name: newCategory }, { kind: "taxRate", name: newTaxRate }, { kind: "quantityUnit", name: newQuantityUnit },
    ].filter(row => row.name),
  });
  const inputDraft = useInputDraft({
    enabled: draftEnabled && !isReadOnlyPreviewActive(), contextKey: `${selection.kind}:${selection.inputDraftId ?? "new"}:${selection.contractDirection ?? ""}`,
    draftId: selection.inputDraftId, formKind: draftContext.formKind ?? "trade_deal", dealId: draftContext.dealId,
    targetId: draftContext.targetId, baseVersion: draftContext.baseVersion, fields: draftFields, editRevision: JSON.stringify(draftFields),
    onHydrate: (draft) => {
      lastRecognizedDraftAttachment.current = typeof draft.fields.primaryAttachmentId === "string" && draft.fields.primaryAttachmentId ? draft.fields.primaryAttachmentId : draft.attachments.filter(row => row.isCurrent).length === 1 ? draft.attachments.find(row => row.isCurrent)!.id : null;
      setForm(current => restoreWorkflowForm(draft, current));
      try { const refs = typeof draft.fields.folioReferences === 'string' ? JSON.parse(draft.fields.folioReferences) : undefined; setDraftFolioReferences(Array.isArray(refs) ? refs as FolioReferenceSnapshot[] : undefined); } catch { setDraftFolioReferences(undefined); }
      const direction = draft.fields.contractDirection === "sale" ? "sale" : "purchase";
      if (selection.kind === "legalContract") {
        const hydratedDealId = draft.dealId ?? (typeof draft.fields.dealId === "string" ? draft.fields.dealId : "");
        const hydratedDeal = boot.deals.find((deal) => deal.id === hydratedDealId);
        setSharedContractDealId(hydratedDealId);
        setForm((current) => ({
          ...current,
          dealId: hydratedDealId,
          contractDealMode: selection.deal ? current.contractDealMode : "existing",
          businessPortfolioId: (typeof draft.fields.businessPortfolioId === "string" && draft.fields.businessPortfolioId)
            ? draft.fields.businessPortfolioId
            : hydratedDeal?.businessPortfolioId ?? current.businessPortfolioId,
        }));
      }
      if (Array.isArray(draft.fields.contractLines) && draft.fields.contractLines.length > 0) {
        const hydratedLines = (draft.fields.contractLines as Array<Record<string, unknown>>).map((row) => createEmptyContractLine(
          typeof row.productId === "string" ? row.productId : "",
          {
            id: typeof row.id === "string" ? row.id : undefined,
            quantity: typeof row.quantity === "string" ? row.quantity : "",
            quantityUnit: typeof row.quantityUnit === "string" ? row.quantityUnit : "吨",
            unitWeightKg: typeof row.unitWeightKg === "string" ? row.unitWeightKg : "",
            pricingMode: row.pricingMode === "total_amount" ? "total_amount" : "unit_price",
            unitPrice: typeof row.unitPrice === "string" ? row.unitPrice : "",
            totalAmount: typeof row.totalAmount === "string" ? row.totalAmount : "",
            taxRate: typeof row.taxRate === "string" ? row.taxRate : "13",
            taxBasis: typeof row.taxBasis === "string" ? row.taxBasis : "",
            tradeTerm: typeof row.tradeTerm === "string" ? row.tradeTerm : "",
            priceBasis: typeof row.priceBasis === "string" ? row.priceBasis : "",
            paymentDays: typeof row.paymentDays === "string" ? row.paymentDays : "",
            validFrom: typeof row.validFrom === "string" ? row.validFrom : "",
            validTo: typeof row.validTo === "string" ? row.validTo : "",
            changeReason: typeof row.changeReason === "string" ? row.changeReason : "",
          },
        ));
        setContractProductLines(current => ({ ...current, [direction]: hydratedLines }));
        setContractProductIds(current => ({ ...current, [direction]: hydratedLines.map((row) => row.productId) }));
        if (typeof draft.fields.commercialTermsScope !== "string" && hasPerProductCommercialTerms(hydratedLines)) {
          setForm(current => ({ ...current, commercialTermsScope: "per_product" }));
        }
      } else if (Array.isArray(draft.fields.productIds)) {
        const hydratedIds = draft.fields.productIds as string[];
        setContractProductIds(current => ({ ...current, [direction]: hydratedIds }));
        setContractProductLines(current => ({
          ...current,
          [direction]: hydratedIds.length ? hydratedIds.map((pid) => createEmptyContractLine(pid)) : [createEmptyContractLine()],
        }));
      }
      if (Array.isArray(draft.fields.executionIds)) setSelectedExecutionIds(draft.fields.executionIds as string[]);
      if (draft.fields.executionOrderDirection === "purchase" || draft.fields.executionOrderDirection === "sale") setExecutionOrderDirection(draft.fields.executionOrderDirection);
      if (typeof draft.fields.recognitionDocumentType === "string") setContractDocumentTypes(current => ({ ...current, [direction]: draft.fields.recognitionDocumentType as RecognitionDocumentType }));
      if (Array.isArray(draft.fields.recognizedFields)) setRecognitionFieldValues(Object.fromEntries((draft.fields.recognizedFields as Array<{field:string;value:string}>).map(row => [row.field, row.value])));
      if (Array.isArray(draft.fields.recognitionAppliedFields)) setRecognitionAppliedFields(new Set(draft.fields.recognitionAppliedFields as Array<keyof ContractRecognition["fields"]>));
      for (const row of (draft.fields.embeddedMasterData ?? []) as Array<Record<string, string>>) {
        if (row.kind === "category") setNewCategory(row.name ?? "");
        if (row.kind === "taxRate") setNewTaxRate(row.name ?? "");
        if (row.kind === "quantityUnit") setNewQuantityUnit(row.name ?? "");
      }
    },
  });
  useEffect(() => { if (inputDraft.draft?.id) onDraftPersisted(inputDraft.draft.id); }, [inputDraft.draft?.id, onDraftPersisted]);
  const currentDraftAttachments = inputDraft.attachments.filter(row => row.isCurrent);
  const selectedDraftAttachment = currentDraftAttachments.find(row => row.id === form.primaryAttachmentId) ?? (currentDraftAttachments.length === 1 ? currentDraftAttachments[0] : undefined);
  useEffect(() => {
    if (selection.kind !== "legalContract" || !selectedDraftAttachment?.sha256) {
      setDuplicateContract(null);
      return;
    }
    let cancelled = false;
    void richerApi.findContractByFileSha256(selectedDraftAttachment.sha256)
      .then((result) => {
        if (!cancelled) {
          setDuplicateContract(result.legalContract || result.folioContractId ? result : null);
        }
      })
      .catch(() => {
        if (!cancelled) setDuplicateContract(null);
      });
    return () => { cancelled = true; };
  }, [selection.kind, selectedDraftAttachment?.sha256]);
  useEffect(() => () => {
    recognitionAbortRef.current?.abort();
  }, []);
  useEffect(() => {
    if (!draftEnabled || !selectedDraftAttachment || lastRecognizedDraftAttachment.current === selectedDraftAttachment.id || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles) return;
    if (selection.kind === "legalContract") {
      lastRecognizedDraftAttachment.current = selectedDraftAttachment.id;
      void recognizeContractRef.current(undefined, selectedDraftAttachment.id, { background: true });
    } else if (selection.kind === "contractRevision") {
      lastRecognizedDraftAttachment.current = selectedDraftAttachment.id;
      void recognizeContractRef.current(undefined, selectedDraftAttachment.id);
    } else if (selection.kind === "execution" && draftContext.dealId) {
      lastRecognizedDraftAttachment.current = selectedDraftAttachment.id;
      void recognizeExecutionOrderRef.current();
    }
  }, [draftEnabled, selectedDraftAttachment, draftContext.dealId, selection.kind, boot.capabilities.recognizeContracts, boot.capabilities.recognizeContractFiles]);
  const activeContractRecognitionFile = selection.kind === "contractRevision"
    ? file
    : selection.kind === "legalContract"
      ? contractFiles[form.contractDirection as "purchase" | "sale"]
      : null;
  useEffect(() => {
    if (autoRecognizeSkipRef.current > 0) {
      autoRecognizeSkipRef.current -= 1;
      return;
    }
    if (!activeContractRecognitionFile) return;
    if (selection.kind !== "legalContract" && selection.kind !== "contractRevision") return;
    if (activeContractRecognitionFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) return;
    if (!boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles) return;
    void recognizeContractRef.current(activeContractRecognitionFile);
    // File identity and document type are the auto-recognition triggers; recognizeContract reads latest form state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeContractRecognitionFile, form.contractDirection, contractDocumentTypes[form.contractDirection as "purchase" | "sale"], selection.kind, boot.capabilities.recognizeContracts, boot.capabilities.recognizeContractFiles]);
  useEffect(() => {
    if (autoRecognizeSkipRef.current > 0) {
      autoRecognizeSkipRef.current -= 1;
      return;
    }
    if (selection.kind !== "execution" || !executionOrderFile) return;
    if (!form.dealId) return;
    if (!boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles) return;
    void recognizeExecutionOrderRef.current(executionOrderFile);
  }, [selection.kind, executionOrderFile, form.dealId, executionOrderDirection, boot.capabilities.recognizeContracts, boot.capabilities.recognizeContractFiles]);
  if (!selection.kind) return null;
  const set = (name: string) => (value: string) =>
    setForm((current) => ({ ...current, [name]: value }));
  const openFolioCreateModal = (request: {
    table: RicherBindingTable;
    role?: FolioCreateRole;
    title?: string;
    onCreated: (sourceId: string) => Promise<void>;
  }) => {
    setError("");
    setFolioCreate(request);
  };
  const selectFromFolio = (
    table: RicherBindingTable,
    onBound: (sourceId: string) => Promise<void>,
    fixedConfiguration?: { roles?: Party["roles"]; customerGroupId?: string },
    initialSelection?: FolioSelection,
  ) => {
    void initialSelection;
    const role: FolioCreateRole | undefined = fixedConfiguration?.roles?.includes("customer")
      ? "客户"
      : fixedConfiguration?.roles?.includes("supplier")
        ? "供应商"
        : undefined;
    openFolioCreateModal({ table, role, onCreated: onBound });
  };
  const clearFolioBinding = () => {
    folioBindingGeneration.current += 1;
    setFolioBinding(null);
  };
  const bindFolioDirect = async (
    table: Exclude<RicherBindingTable, "products">,
    selected: FolioSelection,
    fixedConfiguration: Record<string, unknown>,
    onBound: (sourceId: string) => Promise<void>,
  ) => {
    const generation = folioBindingGeneration.current;
    setInlineSaving(true);
    setError("");
    try {
      const binding = await richerApi.createFolioBinding({ sourceTable: table, folioRecordId: selected.folioRecordId, configuration: fixedConfiguration });
      if (folioBindingGeneration.current !== generation) return;
      await onBound(binding.sourceId);
    } catch (cause) {
      if (folioBindingGeneration.current === generation) setError(errorMessage(cause));
    } finally {
      if (folioBindingGeneration.current === generation) setInlineSaving(false);
    }
  };
  const required = (...keys: string[]) =>
    keys.every((key) => form[key]?.trim());
  const missingContractField = (key: string) => showContractValidation && !form[key]?.trim();
  const frozenOption = (table: FolioReferenceSnapshot['sourceTable'], id: string) => {
    const label = folioReferenceLabel(draftFolioReferences, table, id);
    return label === undefined ? [] : [{ value: id, label }];
  };
  const prependFrozen = (options: Array<{ value: string; label: string }>, table: FolioReferenceSnapshot['sourceTable'], id: string) => {
    const frozen = frozenOption(table, id);
    return frozen.length && !options.some(option => option.value === id && option.label === frozen[0].label) ? [...frozen, ...options.filter(option => option.value !== id)] : options;
  };
  const partyOptions = parties.map((row) => ({
    value: row.id,
    label: `${row.name}（${row.roles.join("、")}）`,
  }));
  const supplierOptions = parties
    .filter((row) => row.status === "active" || row.id === selection.contract?.partyId)
    .map((row) => ({ value: row.id, label: row.taxId ? `${row.name}，${row.taxId}` : row.name }));
  const customerGroupOptions = prependFrozen(customerGroups.filter(row => row.status === 'active' || row.id === selection.customerGroup?.id).map(row => ({ value: row.id, label: row.name })), 'customer_groups', form.customerGroupId);
  const businessPortfolioOptions = businessPortfolios
    .filter((row) => row.customerGroupId === form.customerGroupId && (row.status === "active" || row.id === selection.deal?.businessPortfolioId))
    .map((row) => ({ value: row.id, label: row.name }));
  const contractBusinessPortfolioOptions = businessPortfolios
    .filter((row) => row.status === "active" || row.id === form.businessPortfolioId)
    .map((row) => ({
      value: row.id,
      label: [customerGroups.find((group) => group.id === row.customerGroupId)?.name, row.name].filter(Boolean).join(" / "),
    }));
  const carrierOptions = parties
    .filter((row) => row.status === "active" && row.roles.includes("carrier"))
    .map((row) => ({ value: row.id, label: row.name }));
  const supplierOptionsWithFolio = prependFrozen(supplierOptions, 'parties', form.contractPartyId);
  const carrierOptionsWithFolio = prependFrozen(carrierOptions, 'parties', form.carrierPartyId);
  const ownEntityOptions = ownEntities.filter(row => row.status === 'active' || row.id === selection.contract?.ownEntityId).map(row => ({ value: row.id, label: row.shortName ? `${row.shortName}，${row.name}` : row.name }));
  const ownEntityOptionsWithFrozen = prependFrozen(ownEntityOptions, 'own_entities', form.ownEntityId);
  const dealOptions = deals.map((row) => ({
    value: row.id,
    label: dealDisplayName(row),
  }));
  const localBootForPath = { ...boot, customerGroups, businessPortfolios };
  const contractDealOptions = deals
    .filter((row) => row.status === "active" || row.id === sharedContractDealId)
    .map((row) => ({
      value: row.id,
      label: `${dealBusinessPath(localBootForPath, row)}（${row.code}）`,
    }));
  const executionOptions = boot.executions
    .filter((row) => selection.kind !== "freight" || !selection.deal || row.dealId === selection.deal.id)
    .map((row) => ({
    value: row.id,
    label: labelOfExecution(boot.executions, row.id, boot.deals),
    }));
  const ownerOptions = boot.profiles
    .filter((profile) => profile.role === "sales")
    .map((profile) => ({
      value: profile.authUserId,
      label: profile.displayName,
    }));
  const activeProducts = products.filter((product) => product.status === "active");
  const selectedProduct = activeProducts.find((product) => product.id === form.productId);
  const selectedProductCategory = categories.find((category) => category.id === selectedProduct?.categoryId);
  const productOptions = prependFrozen(activeProducts.map(product => ({ value: product.id, label: productDisplayName(product) })), 'products', form.productId);
  const taxRateOptions = (selected: string) => STANDARD_TAX_RATE_OPTIONS.some((option) => option.value === selected) || !selected
    ? STANDARD_TAX_RATE_OPTIONS
    : [...STANDARD_TAX_RATE_OPTIONS, { value: selected, label: `${selected}%` }];
  const quantityUnitOptions = [...new Set(["吨", "箱", "袋", "KG", "件", "包", form.quantityUnit, ...boot.legalContracts.map((contract) => contract.quantityUnit).filter((unit): unit is string => Boolean(unit))].filter(Boolean))].map((unit) => ({ value: unit, label: unit }));
  const executionBasisOptions = boot.legalContracts.flatMap((contract) => (contract.executionBases ?? []).filter((basis) => basis.entryStatus === "completed" && Number(basis.remainingQuantity ?? 1) > 0).map((basis) => ({ contract, basis })));
  const selectedPurchaseBasis = executionBasisOptions.find((row) => row.basis.id === form.purchaseExecutionBasisId);
  const linkedOptions: Record<
    LinkedType,
    Array<{ value: string; label: string }>
  > = {
    party: partyOptions,
    trade_deal: dealOptions,
    execution: executionOptions,
    settlement_period: boot.settlementPeriods.map((row) => ({
      value: row.id,
      label: `${labelOfDeal(boot.deals, row.dealId)}，${row.periodStart}`,
    })),
    legal_contract: boot.legalContracts.map((row) => ({
      value: row.id,
      label: `${row.direction === "purchase" ? "采购" : "销售"}，${
        row.contractNumber
      }`,
    })),
  };
  const contractCommercialPayload = () => ({
    ownEntityId: form.ownEntityId,
    partyId: form.contractPartyId,
    currency: form.currency as Currency,
    quantity: form.quantity,
    quantityUnit: form.quantityUnit,
    pricingMode: form.pricingMode as "unit_price" | "total_amount",
    ...(form.pricingMode === "total_amount" ? { totalAmount: form.totalAmount } : { unitPrice: form.unitPrice }),
    taxBasis: form.taxBasis as "tax_inclusive" | "tax_exclusive",
    taxRate: form.taxRate,
    priceBasis: form.priceBasis as "delivered" | "ex_works",
    paymentDays: Number(form.paymentDays || 0),
    executionStartDate: form.start,
    executionEndDate: form.end,
  });
  const selectedContractDeal = selection.deal ?? deals.find((deal) => deal.id === (sharedContractDealId || selection.contract?.dealId || form.dealId));
  const chooseContractBusinessPortfolio = (value: string) => {
    const currentDeal = deals.find((deal) => deal.id === (sharedContractDealId || form.dealId));
    const keepDeal = Boolean(currentDeal && (!value || currentDeal.businessPortfolioId === value));
    if (!keepDeal) {
      recognitionRequestIdRef.current += 1;
      setRecognizing(false);
      setRecognitionError("");
      setContractRecognition(null);
      setRecognitionApplied(false);
      setSharedContractDealId("");
      setContractDrafts((current) => ({
        purchase: { ...current.purchase, dealId: "" },
        sale: { ...current.sale, dealId: "" },
      }));
    }
    setForm((current) => ({
      ...current,
      businessPortfolioId: value,
      ...(keepDeal ? {} : { dealId: "" }),
    }));
  };
  const chooseContractDeal = (value: string, overrideDeal?: TradeDeal) => {
    const deal = overrideDeal ?? deals.find((row) => row.id === value);
    const dealProductId = deal?.productId ?? "";
    setSharedContractDealId(value);
    if (dealProductId) {
      setContractProductIds((current) => ({
        purchase: current.purchase.some(Boolean) ? current.purchase : [dealProductId],
        sale: current.sale.some(Boolean) ? current.sale : [dealProductId],
      }));
      setContractProductLines((current) => ({
        purchase: current.purchase.some((row) => row.productId) ? current.purchase : [createEmptyContractLine(dealProductId)],
        sale: current.sale.some((row) => row.productId) ? current.sale : [createEmptyContractLine(dealProductId)],
      }));
    }
    if (contractRecognition?.dealId && contractRecognition.dealId !== value) {
      recognitionRequestIdRef.current += 1;
      setRecognizing(false);
      setRecognitionError("");
      setContractRecognition(null);
      setRecognitionApplied(false);
    }
    setContractDrafts((current) => ({
      purchase: { ...current.purchase, dealId: value },
      sale: { ...current.sale, dealId: value },
    }));
    setForm((current) => ({
      ...current,
      dealId: value,
      ...(deal?.businessPortfolioId ? { businessPortfolioId: deal.businessPortfolioId } : {}),
    }));
  };
  const addContractLineRow = () => {
    const today = new Date().toISOString().slice(0, 10);
    setContractLineRows((current) => [
      ...current,
      { productId: "", quantity: "", quantityUnit: selection.contract?.quantityUnit ?? "箱", unitWeightKg: "", pricingMode: "unit_price", unitPrice: "", totalAmount: "", taxRate: selection.contract?.taxRate ?? "13", taxBasis: "", tradeTerm: "", priceBasis: "", paymentDays: "", validFrom: today, validTo: "", changeReason: "" },
    ]);
  };
  const updateContractLineRow = (index: number, patch: Partial<EditableContractLine>) => {
    setContractLineRows((current) => current.map((row, idx) => idx === index ? { ...row, ...patch } : row));
  };
  const removeContractLineRow = (index: number) => {
    setContractLineRows((current) => current.filter((_, idx) => idx !== index));
  };
  const handleInlinePortfolioCreated = (portfolio: BusinessPortfolio) => {
    setBusinessPortfolios((current) => [...current.filter((row) => row.id !== portfolio.id), portfolio]);
    onBusinessPortfolioCreated?.(portfolio);
    chooseContractBusinessPortfolio(portfolio.id);
    notify("业务组已新建并自动选中", "success");
  };
  const handleInlineDealCreated = (deal: TradeDeal) => {
    setDeals((current) => [...current.filter((row) => row.id !== deal.id), deal]);
    onDealCreated?.(deal);
    chooseContractDeal(deal.id, deal);
    notify("业务已新建并自动选中", "success");
  };
  const contractDirection = form.contractDirection === "sale" ? "sale" : "purchase";
  const isPerProductTerms = form.commercialTermsScope === "per_product";
  const selectedContractProductIds = contractProductIds[contractDirection];
  const selectedContractLines = contractProductLines[contractDirection];
  const hasPricedContractLine = selectedContractLines.some((row) =>
    row.pricingMode === "total_amount" ? Boolean(row.totalAmount.trim()) : Boolean(row.unitPrice.trim()),
  );
  const switchCommercialTermsScope = (nextScope: "unified" | "per_product") => {
    if (nextScope === (isPerProductTerms ? "per_product" : "unified")) return;
    if (nextScope === "per_product") {
      setContractProductLines((current) => ({
        ...current,
        [contractDirection]: current[contractDirection].map((line) => ({
          ...line,
          taxBasis: line.taxBasis || form.taxBasis || "tax_inclusive",
          tradeTerm: line.tradeTerm || form.tradeTerm || "",
          priceBasis: line.priceBasis || form.priceBasis || "delivered",
          paymentDays: line.paymentDays !== "" ? line.paymentDays : form.paymentDays,
        })),
      }));
      setForm((current) => ({ ...current, commercialTermsScope: "per_product" }));
      return;
    }
    const firstWithTax = selectedContractLines.find((line) => line.taxBasis)?.taxBasis;
    const firstWithTradeTerm = selectedContractLines.find((line) => line.tradeTerm)?.tradeTerm;
    const firstWithPriceBasis = selectedContractLines.find((line) => line.priceBasis)?.priceBasis;
    const firstWithPaymentDays = selectedContractLines.find((line) => line.paymentDays !== "")?.paymentDays;
    setForm((current) => ({
      ...current,
      commercialTermsScope: "unified",
      taxBasis: current.taxBasis || firstWithTax || "tax_inclusive",
      tradeTerm: current.tradeTerm || firstWithTradeTerm || "",
      priceBasis: current.priceBasis || firstWithPriceBasis || "delivered",
      paymentDays: current.paymentDays !== "" ? current.paymentDays : (firstWithPaymentDays ?? ""),
    }));
  };
  const updateContractProduct = (index: number, productId: string) => {
    setContractProductIds((current) => ({
      ...current,
      [contractDirection]: current[contractDirection].map((value, currentIndex) => currentIndex === index ? productId : value),
    }));
    setContractProductLines((current) => ({
      ...current,
      [contractDirection]: current[contractDirection].map((row, currentIndex) => currentIndex === index ? { ...row, productId } : row),
    }));
  };
  const updateContractProductLine = (index: number, patch: Partial<EditableContractLine>) => {
    setContractProductLines((current) => ({
      ...current,
      [contractDirection]: current[contractDirection].map((row, currentIndex) => currentIndex === index ? { ...row, ...patch } : row),
    }));
    if (patch.productId !== undefined) {
      setContractProductIds((current) => ({
        ...current,
        [contractDirection]: current[contractDirection].map((value, currentIndex) => currentIndex === index ? patch.productId! : value),
      }));
    }
  };
  const addContractProduct = () => {
    setContractProductIds((current) => ({ ...current, [contractDirection]: [...current[contractDirection], ""] }));
    setContractProductLines((current) => {
      const prev = current[contractDirection].at(-1);
      const nextLine = createEmptyContractLine("", prev ? {
        quantityUnit: prev.quantityUnit || "吨",
        taxRate: prev.taxRate || "13",
        ...(isPerProductTerms ? {
          taxBasis: prev.taxBasis || form.taxBasis || "tax_inclusive",
          tradeTerm: prev.tradeTerm || form.tradeTerm || "",
          priceBasis: prev.priceBasis || form.priceBasis || "delivered",
          paymentDays: prev.paymentDays !== "" ? prev.paymentDays : form.paymentDays,
        } : {}),
      } : undefined);
      return { ...current, [contractDirection]: [...current[contractDirection], nextLine] };
    });
  };
  const removeContractProduct = (index: number) => {
    setContractProductIds((current) => ({
      ...current,
      [contractDirection]: current[contractDirection].filter((_, currentIndex) => currentIndex !== index),
    }));
    setContractProductLines((current) => ({
      ...current,
      [contractDirection]: current[contractDirection].filter((_, currentIndex) => currentIndex !== index),
    }));
  };
  const validatedContractProductIds = () => {
    const productIds = (usesLineEditor ? selectedContractLines.map((row) => row.productId.trim()) : selectedContractProductIds.map((productId) => productId.trim()));
    if (!productIds.length || productIds.some((productId) => !productId)) throw new ApiError("请为合同至少选择一个产品。", 400);
    if (new Set(productIds).size !== productIds.length) throw new ApiError("同一个产品不能在一份合同中重复关联。", 400);
    return productIds;
  };
  const validatedContractLines = (): ContractLineInput[] => {
    validatedContractProductIds();
    return selectedContractLines.map((row, index) => {
      let paymentDays: number | null = null;
      if (isPerProductTerms && row.paymentDays.trim() !== "") {
        const rawDays = row.paymentDays.trim();
        if (!/^\d+$/.test(rawDays) || Number(rawDays) > 3650) {
          throw new ApiError(`产品 ${index + 1} 的账期请输入 0 到 3650 之间的整数天数。`, 400);
        }
        paymentDays = Number(rawDays);
      }
      return {
        ...(row.id ? { id: row.id } : {}),
        productId: row.productId.trim(),
        quantity: row.quantity.trim() || null,
        quantityUnit: row.quantityUnit.trim() || null,
        unitWeightKg: row.unitWeightKg.trim() || null,
        pricingMode: row.pricingMode,
        unitPrice: row.pricingMode === "unit_price" ? (row.unitPrice.trim() || null) : null,
        totalAmount: row.pricingMode === "total_amount" ? (row.totalAmount.trim() || null) : null,
        taxRate: row.taxRate.trim() || null,
        taxBasis: isPerProductTerms ? ((row.taxBasis.trim() || null) as ContractLineInput["taxBasis"]) : null,
        tradeTerm: isPerProductTerms ? ((row.tradeTerm.trim() || null) as ContractLineInput["tradeTerm"]) : null,
        priceBasis: isPerProductTerms ? ((row.priceBasis.trim() || null) as ContractLineInput["priceBasis"]) : null,
        paymentDays,
        validFrom: row.validFrom.trim() || null,
        validTo: row.validTo.trim() || null,
        changeReason: row.changeReason.trim(),
      };
    });
  };
  const contractLinesSummary = computeContractLinesTaxSummary(selectedContractLines, form.taxBasis || "tax_inclusive", isPerProductTerms);
  const contractCurrency = (form.currency || "CNY") as Currency;
  const contractTaxTag = contractLinesSummary.taxBasis === "mixed"
    ? "折算含税"
    : contractLinesSummary.taxBasis === "tax_exclusive"
      ? "未税"
      : "含税";
  const contractProductEditor = usesLineEditor ? (
    <fieldset className="richer-form-section richer-contract-products">
      <legend>产品明细</legend>
      <div className="richer-contract-products__list">
        {selectedContractLines.map((row, index) => {
          const selectedElsewhere = new Set(selectedContractLines.filter((_, currentIndex) => currentIndex !== index).map((item) => item.productId));
          const options = prependFrozen([
            ...products
              .filter((product) => (product.status === "active" || product.id === row.productId) && !selectedElsewhere.has(product.id))
              .map((product) => ({ value: product.id, label: productDisplayName(product) })),
            ...productOptions.filter((option) => folioOptionSelection(option.value) && !selectedElsewhere.has(option.value)),
          ], 'products', row.productId);
          const lineSubtotal = computeContractLineSubtotal(row);
          const lineRow = (
            <div className={`richer-contract-line-row${selectedContractLines.length > 1 ? " has-remove" : ""}`}>
              <SelectField
                label={`产品 ${index + 1}`}
                required
                highlight={showContractValidation && !row.productId.trim()}
                options={options}
                value={row.productId}
                onChange={(value) => { const selected = folioOptionSelection(value); if (!selected) { updateContractProductLine(index, { productId: value }); return; } selectFromFolio("products", async (sourceId) => { setProducts(await richerApi.products()); updateContractProductLine(index, { productId: sourceId }); }, undefined, selected); }}
                createAction={boot.capabilities.createProducts ? {
                  label: "新增产品",
                  onSelect: () => openFolioCreateModal({
                    table: "products",
                    onCreated: async (sourceId) => {
                      setProducts(await richerApi.products());
                      updateContractProductLine(index, { productId: sourceId });
                      notify("产品已写入 Folio 并自动选中", "success");
                    },
                  }),
                } : undefined}
                wrapOptionLabels
              />
              <Field label="数量" inputMode="decimal" placeholder="留空即框架" value={row.quantity} onChange={(value) => updateContractProductLine(index, { quantity: value })} />
              <SelectField label="数量单位" options={quantityUnitOptions} value={row.quantityUnit} onChange={(value) => updateContractProductLine(index, { quantityUnit: value })} sortOptions={false} />
              <SelectField label="计价方式" options={[{ value: "unit_price", label: "按单价" }, { value: "total_amount", label: "按总价" }]} value={row.pricingMode} onChange={(value) => updateContractProductLine(index, { pricingMode: value as "unit_price" | "total_amount" })} sortOptions={false} />
              {row.pricingMode === "total_amount" ? (
                <Field label="行总价" inputMode="decimal" placeholder="留空待报价" value={row.totalAmount} onChange={(value) => updateContractProductLine(index, { totalAmount: value })} />
              ) : (
                <Field label="单价" inputMode="decimal" placeholder="留空待报价" value={row.unitPrice} onChange={(value) => updateContractProductLine(index, { unitPrice: value })} />
              )}
              <SelectField label="增值税率" options={taxRateOptions(row.taxRate)} value={row.taxRate} onChange={(value) => updateContractProductLine(index, { taxRate: value })} sortOptions={false} />
              <div className="richer-contract-line-row__subtotal" aria-label={`产品 ${index + 1} 行小计`}>
                <span>行小计</span>
                <strong>{lineSubtotal !== null ? formatAmount(lineSubtotal.toFixed(2), contractCurrency) : "—"}</strong>
              </div>
              {selectedContractLines.length > 1 ? (
                <div className="richer-contract-line-row__remove">
                  <Button aria-label={`移除产品 ${index + 1}`} icon={<Trash2 size={15} />} variant="danger" onClick={() => removeContractProduct(index)}><span className="sr-only">移除</span></Button>
                </div>
              ) : null}
            </div>
          );
          if (!isPerProductTerms) {
            return <div className="richer-contract-line-item" key={`${index}:${row.id ?? row.productId}`}>{lineRow}</div>;
          }
          return (
            <div className="richer-contract-line-item is-per-product" key={`${index}:${row.id ?? row.productId}`}>
              {lineRow}
              <div className="richer-contract-line-terms-row" aria-label={`产品 ${index + 1} 商业条款`}>
                <SelectField
                  label="当前报价是否含税"
                  options={TAX_OPTIONS}
                  value={row.taxBasis || form.taxBasis || "tax_inclusive"}
                  onChange={(value) => updateContractProductLine(index, { taxBasis: value })}
                  sortOptions={false}
                />
                <SelectField
                  label="贸易术语"
                  emptyLabel="选填，如 DDP / FOB / EXW"
                  options={TRADE_TERM_OPTIONS}
                  value={row.tradeTerm}
                  onChange={(value) => {
                    const derivedBasis = tradeTermToPriceBasis(value);
                    updateContractProductLine(index, {
                      tradeTerm: value,
                      ...(derivedBasis ? { priceBasis: derivedBasis } : {}),
                    });
                  }}
                  sortOptions={false}
                />
                <SelectField
                  label="报价交付方式"
                  options={PRICE_OPTIONS}
                  value={row.priceBasis || form.priceBasis || "delivered"}
                  onChange={(value) => updateContractProductLine(index, { priceBasis: value })}
                  sortOptions={false}
                />
                <Field
                  label={paymentTermsLabel(contractDirection)}
                  inputMode="numeric"
                  value={row.paymentDays}
                  onChange={(value) => updateContractProductLine(index, { paymentDays: value })}
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="richer-contract-products__footer">
        <div className="richer-contract-products__actions">
          <Button disabled={selectedContractLines.length >= 50 || selectedContractLines.some((row) => !row.productId)} icon={<Plus size={15} />} variant="secondary" onClick={addContractProduct}>增加产品</Button>
        </div>
        {contractLinesSummary.pricedLineCount > 0 ? (
          <div className="richer-contract-products__total" role="status" aria-live="polite">
            {contractLinesSummary.total !== null ? (
              <>
                <span>预计合同总额（{contractTaxTag}）</span>
                <strong>{formatAmount(contractLinesSummary.total.toFixed(2), contractCurrency)}</strong>
                {contractLinesSummary.taxBasis === "mixed" && contractLinesSummary.taxExclusiveTotal !== null ? (
                  <small>未税 {formatAmount(contractLinesSummary.taxExclusiveTotal.toFixed(2), contractCurrency)}</small>
                ) : null}
              </>
            ) : (
              <span>预计合同总额（含税/未税混合，补齐税率后自动折算）</span>
            )}
          </div>
        ) : null}
      </div>
    </fieldset>
  ) : (
    <fieldset className="richer-form-section richer-contract-products"><legend>产品明细</legend>
      <div className="richer-contract-products__list">
        {selectedContractProductIds.map((productId, index) => {
          const selectedElsewhere = new Set(selectedContractProductIds.filter((_, currentIndex) => currentIndex !== index));
          const options = prependFrozen([
            ...products
            .filter((product) => (product.status === "active" || product.id === productId) && !selectedElsewhere.has(product.id))
            .map((product) => ({ value: product.id, label: productDisplayName(product) })),
            ...productOptions.filter((option) => folioOptionSelection(option.value) && !selectedElsewhere.has(option.value)),
          ], 'products', productId);
          return <div className="richer-contract-products__row" key={`${index}:${productId}`}>
            <SelectField
              label={`产品 ${index + 1}`}
              required
              options={options}
              value={productId}
              onChange={(value) => { const selected = folioOptionSelection(value); if (!selected) { updateContractProduct(index, value); return; } selectFromFolio("products", async (sourceId) => { setProducts(await richerApi.products()); updateContractProduct(index, sourceId); }, undefined, selected); }}
              createAction={boot.capabilities.createProducts ? {
                label: "新增产品",
                onSelect: () => openFolioCreateModal({
                  table: "products",
                  onCreated: async (sourceId) => {
                    setProducts(await richerApi.products());
                    updateContractProduct(index, sourceId);
                    notify("产品已写入 Folio 并自动选中", "success");
                  },
                }),
              } : undefined}
              wrapOptionLabels
            />
            <Button aria-label={`移除产品 ${index + 1}`} disabled={selectedContractProductIds.length === 1} icon={<Trash2 size={15} />} variant="danger" onClick={() => removeContractProduct(index)}>移除</Button>
          </div>;
        })}
      </div>
      <div className="richer-contract-products__actions"><Button disabled={selectedContractProductIds.length >= 50 || selectedContractProductIds.some((productId) => !productId)} icon={<Plus size={15} />} variant="secondary" onClick={addContractProduct}>增加产品</Button></div>
    </fieldset>
  );
  const customerPartyOptions = prependFrozen([
    ...parties
    .filter((row) => row.status === "active" || row.id === selection.contract?.partyId)
    .map((row) => ({ value: row.id, label: row.taxId ? `${row.name}，${row.taxId}` : row.name })),
  ], 'parties', form.contractPartyId);
  const contractCustomer = parties.find((row) => row.id === form.contractPartyId);
  const contractCustomerGroup = contractCustomer?.customerGroupId
    ? customerGroups.find((group) => group.id === contractCustomer.customerGroupId)?.name ?? contractCustomer.customerGroupName ?? '集团资料不可见'
    : contractCustomer ? '主体未关联集团' : form.contractPartyId ? '主体资料不可见' : '选择客户往来主体后带入';
  const contractCustomerGroupHint = contractCustomer && selectedContractDeal?.customerGroupId && contractCustomer.customerGroupId !== selectedContractDeal.customerGroupId
    ? '该主体不属于业务集团，合同可以录入，订单登记和应收结算仍要求主体属于业务集团。'
    : undefined;
  const chooseOwnEntity = (value: string) => {
    const selected = folioOptionSelection(value);
    if (!selected) { set("ownEntityId")(value); return; }
    void bindFolioDirect("own_entities", selected, {}, async (sourceId) => { setOwnEntities(await richerApi.ownEntities()); set("ownEntityId")(sourceId); });
  };
  const chooseParty = (value: string, roles: Party["roles"]) => {
    const selected = folioOptionSelection(value);
    if (!selected) { set("contractPartyId")(value); return; }
    void bindFolioDirect("parties", selected, { roles }, async (sourceId) => {
      const refreshed = await richerApi.parties();
      setParties(refreshed);
      set("contractPartyId")(sourceId);
    });
  };
  const switchContractDirection = async (direction: "purchase" | "sale") => {
    if (direction === form.contractDirection) return;
    if (!selection.deal && selection.kind === "legalContract") {
      recognitionAbortRef.current?.abort();
      recognitionAbortRef.current = null;
      recognitionRequestIdRef.current += 1;
      setRecognizing(false);
      setAiPopoverOpen(false);
      setContractRecognition(null);
      setRecognitionError("");
      setRecognitionApplied(false);
      setRecognitionAppliedFields(new Set());
      setRecognitionFieldValues({});
      const prevDir = form.contractDirection === "sale" ? "sale" : "purchase";
      setContractProductIds(current => ({ ...current, [direction]: current[prevDir] }));
      setContractProductLines(current => ({ ...current, [direction]: current[prevDir].map((row) => ({ ...row })) }));
      setForm(current => ({ ...current, contractDirection: direction }));
      return;
    }
    if (pendingAttachmentCount) { setError("请先重试或移除未上传的附件，再切换合同方向。"); return; }
    try {
      setSaving(true);
      if (inputDraft.dirty || inputDraft.draft) await inputDraft.save();
      onSwitchContractDirection(direction);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setSaving(false); }
  };
  const recognizeContract = async (sourceFile?: File | null, targetAttachmentId?: string, options?: { background?: boolean }) => {
    const background = Boolean(options?.background);
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId || undefined;
    const contractFile = sourceFile ?? (selection.kind === "contractRevision" ? file : contractFiles[direction]);
    const targetAttachment = targetAttachmentId
      ? currentDraftAttachments.find((item) => item.id === targetAttachmentId) ?? selectedDraftAttachment
      : selectedDraftAttachment ?? currentDraftAttachments[0];
    const documentType = contractDocumentTypes[direction];
    setRecognitionError("");
    setRecognitionApplied(false);
    if (!boot.capabilities.recognizeContracts) {
      if (!background) setRecognitionError("千问识别服务尚未配置，请联系系统管理员。");
      return;
    }
    if (!contractFile && !targetAttachment) {
      if (!background) setRecognitionError(`请先上传${RECOGNITION_DOCUMENT_TYPE_LABELS[documentType]}。`);
      return;
    }
    if (contractFile && contractFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) {
      if (!background) setRecognitionError("合同识别文件不能超过 10 MB。");
      return;
    }
    if (!boot.capabilities.recognizeContractFiles) {
      if (!background) setRecognitionError("合同视觉识别功能尚未启用，请联系管理员或稍后重试。");
      return;
    }
    recognitionAbortRef.current?.abort();
    const controller = new AbortController();
    recognitionAbortRef.current = controller;
    const requestId = ++recognitionRequestIdRef.current;
    try {
      setRecognizing(true);
      if (draftEnabled && (!inputDraft.draft || inputDraft.dirty)) await inputDraft.save();
      const recognition = await richerApi.recognizeContract({ dealId, direction, documentType, ...(draftEnabled && inputDraft.draft && targetAttachment ? { draftId: inputDraft.draft.id, attachmentId: targetAttachment.id } : { file: contractFile ?? undefined }) }, controller.signal);
      if (recognitionRequestIdRef.current !== requestId) return;
      setContractRecognition(recognition);
      if (background) {
        notify("AI 识别完成，可点击「查看识别结果」核对填入", "info");
      } else {
        setAiPopoverOpen(true);
      }
      setRecognitionAppliedFields(new Set());
      setRecognitionFieldValues(Object.fromEntries(Object.entries(recognition.fields).map(([name, field]) => [name, field?.value ?? ""])) as Partial<Record<keyof ContractRecognition["fields"], string>>);
      setRecognitionDirectCosts(recognition.directCosts.map((cost) => ({ label: cost.label.value ?? "", amount: cost.amount.value ?? "" })));
      setRecognitionIdentityTargets({ first: "ownEntity", second: "party" });
      setRecognitionIdentitySelections({ first: recognition.matches.ownEntityId ?? "", second: recognition.matches.partyId ?? "" });
      setForm((current) => ({
        ...current,
        ...(recognition.matches.ownEntityId && !current.ownEntityId ? { ownEntityId: recognition.matches.ownEntityId } : {}),
        ...(recognition.matches.partyId && !current.contractPartyId ? { contractPartyId: recognition.matches.partyId } : {}),
      }));
    } catch (cause) {
      if (controller.signal.aborted || recognitionRequestIdRef.current !== requestId) return;
      setContractRecognition(null);
      setRecognitionError(errorMessage(cause));
      if (!background) setAiPopoverOpen(true);
    } finally {
      if (recognitionRequestIdRef.current === requestId) setRecognizing(false);
    }
  };
  const recognizeExecutionOrder = async (sourceFile?: File | null) => {
    const orderFile = sourceFile ?? executionOrderFile;
    setRecognitionError("");
    if (!boot.capabilities.recognizeContracts) {
      setRecognitionError("千问识别服务尚未配置，请联系系统管理员。");
      return;
    }
    if (!form.dealId) {
      setRecognitionError("请先选择业务，选择文件后会自动识别。");
      return;
    }
    if (!orderFile && !selectedDraftAttachment) {
      setRecognitionError("请先上传订单。");
      return;
    }
    if (!boot.capabilities.recognizeContractFiles) {
      setRecognitionError("订单视觉识别功能尚未启用，请联系管理员或稍后重试。");
      return;
    }
    const requestId = ++recognitionRequestIdRef.current;
    try {
      setRecognizing(true);
      if (draftEnabled) await inputDraft.save();
      const recognition = await richerApi.recognizeContract({ dealId: form.dealId, direction: executionOrderDirection, documentType: "order", ...(draftEnabled && inputDraft.draft && selectedDraftAttachment ? { draftId: inputDraft.draft.id, attachmentId: selectedDraftAttachment.id } : { file: orderFile ?? undefined }) });
      if (recognitionRequestIdRef.current !== requestId) return;
      setExecutionOrderRecognition(recognition);
      setExecutionOrderAppliedFields(new Set());
    } catch (cause) {
      if (recognitionRequestIdRef.current !== requestId) return;
      setExecutionOrderRecognition(null);
      setRecognitionError(errorMessage(cause));
    } finally {
      if (recognitionRequestIdRef.current === requestId) setRecognizing(false);
    }
  };
  /* Latest recognizers are invoked from effects and click handlers, never during render. */
  /* eslint-disable react-hooks/refs -- assigning latest async functions for effects/click handlers */
  recognizeContractRef.current = recognizeContract;
  recognizeExecutionOrderRef.current = recognizeExecutionOrder;
  /* eslint-enable react-hooks/refs */
  const applyExecutionOrderField = (fieldName: keyof typeof ORDER_RECOGNITION_FORM_FIELDS) => {
    if (!executionOrderRecognition) return;
    if (executionOrderRecognition.dealId !== form.dealId || executionOrderRecognition.direction !== executionOrderDirection) {
      setExecutionOrderRecognition(null);
      setRecognitionError("识别结果与当前业务或订单方向不一致，请重新识别。");
      return;
    }
    const value = executionOrderRecognition.fields[fieldName].value;
    if (!value) return;
    setForm((current) => ({ ...current, [ORDER_RECOGNITION_FORM_FIELDS[fieldName]]: value }));
    setExecutionOrderAppliedFields((current) => new Set(current).add(fieldName));
    notify(`已填入${CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}`, "success");
  };
  const applyExecutionOrderRecognition = () => {
    if (!executionOrderRecognition) return;
    if (executionOrderRecognition.dealId !== form.dealId || executionOrderRecognition.direction !== executionOrderDirection) {
      setExecutionOrderRecognition(null);
      setRecognitionError("识别结果与当前业务或订单方向不一致，请重新识别。");
      return;
    }
    const availableFields = (Object.keys(ORDER_RECOGNITION_FORM_FIELDS) as Array<keyof typeof ORDER_RECOGNITION_FORM_FIELDS>)
      .filter((fieldName) => Boolean(executionOrderRecognition.fields[fieldName].value));
    setForm((current) => Object.fromEntries(Object.entries(current).concat(availableFields.map((fieldName) => [ORDER_RECOGNITION_FORM_FIELDS[fieldName], executionOrderRecognition.fields[fieldName].value!]))) as Record<string, string>);
    setExecutionOrderAppliedFields(new Set(availableFields));
    notify("已填入订单识别字段", "success");
  };
  const applyContractRecognition = () => {
    if (!contractRecognition) return;
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId;
    if ((contractRecognition.dealId && dealId && contractRecognition.dealId !== dealId) || contractRecognition.direction !== direction) {
      setContractRecognition(null);
      setRecognitionApplied(false);
      setRecognitionError("识别结果与当前业务项目或合同方向不一致，请重新识别。");
      return;
    }
    const recognizedCosts = recognitionDirectCosts.flatMap((cost) =>
      cost.label.trim() && cost.amount.trim() ? [{ label: cost.label.trim(), amount: cost.amount.trim() }] : [],
    );
    const recognizedQuantity = recognitionFieldValues.quantity ?? contractRecognition.fields.quantity?.value ?? "";
    const recognizedQuantityUnit = recognitionFieldValues.quantityUnit ?? contractRecognition.fields.quantityUnit?.value ?? "";
    const recognizedUnitPrice = recognitionFieldValues.unitPrice ?? contractRecognition.fields.unitPrice?.value ?? "";
    const recognizedTotalAmount = recognitionFieldValues.totalAmount ?? contractRecognition.fields.totalAmount?.value ?? "";
    const recognizedTaxRate = recognitionFieldValues.taxRate ?? contractRecognition.fields.taxRate?.value ?? "";
    if (usesLineEditor && (recognizedQuantity || recognizedQuantityUnit || recognizedUnitPrice || recognizedTotalAmount || recognizedTaxRate)) {
      setContractProductLines((current) => {
        const rows = current[direction].length ? [...current[direction]] : [createEmptyContractLine()];
        const first = { ...rows[0]! };
        if (recognizedQuantity) first.quantity = recognizedQuantity;
        if (recognizedQuantityUnit) first.quantityUnit = recognizedQuantityUnit;
        if (recognizedUnitPrice) { first.pricingMode = "unit_price"; first.unitPrice = recognizedUnitPrice; }
        else if (recognizedTotalAmount) { first.pricingMode = "total_amount"; first.totalAmount = recognizedTotalAmount; }
        if (recognizedTaxRate) first.taxRate = recognizedTaxRate;
        rows[0] = first;
        return { ...current, [direction]: rows };
      });
    }
    setForm((current) => {
      const next: Record<string, string> = { ...current };
      for (const [fieldName, formName] of Object.entries(CONTRACT_RECOGNITION_FORM_FIELDS) as Array<[keyof ContractRecognition["fields"], string]>) {
        if (usesLineEditor && (fieldName === "quantity" || fieldName === "quantityUnit" || fieldName === "unitPrice" || fieldName === "totalAmount" || fieldName === "taxRate")) continue;
        const value = recognitionFieldValues[fieldName] ?? contractRecognition.fields[fieldName]?.value;
        if (value) next[formName] = value;
      }
      if (usesLineEditor) {
        const recognizedEffective = recognitionFieldValues.effectiveDate ?? contractRecognition.fields.effectiveDate?.value;
        const recognizedExpiry = recognitionFieldValues.expiryDate ?? contractRecognition.fields.expiryDate?.value;
        const recognizedStart = recognitionFieldValues.executionStartDate ?? contractRecognition.fields.executionStartDate?.value;
        const recognizedEnd = recognitionFieldValues.executionEndDate ?? contractRecognition.fields.executionEndDate?.value;
        if (!recognizedEffective && recognizedStart && !next.effectiveDate) next.effectiveDate = recognizedStart;
        if (!recognizedExpiry && recognizedEnd && !next.expiryDate) next.expiryDate = recognizedEnd;
      }
      if (!usesLineEditor) {
        if (recognizedUnitPrice) next.pricingMode = "unit_price";
        else if (recognizedTotalAmount) next.pricingMode = "total_amount";
      }
      if (selection.kind === "contractRevision") {
        next.amendmentType = "content_update";
      }
      return next;
    });
    if (recognizedCosts.length > 0) notify("识别到其他费用，请保存合同并建立背靠背关系后单独追加。", "info");
    setRecognitionApplied(true);
    setRecognitionAppliedFields(new Set((Object.keys(CONTRACT_RECOGNITION_FORM_FIELDS) as Array<keyof ContractRecognition["fields"]>).filter((fieldName) => {
      const value = recognitionFieldValues[fieldName] ?? contractRecognition.fields[fieldName]?.value;
      return Boolean(value);
    })));
    notify(`已填入${direction === "purchase" ? "采购" : "销售"}合同的全部识别字段`, "success");
  };
  const applyRecognizedField = (fieldName: keyof ContractRecognition["fields"]) => {
    if (!contractRecognition) return;
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId;
    if ((contractRecognition.dealId && dealId && contractRecognition.dealId !== dealId) || contractRecognition.direction !== direction) {
      setContractRecognition(null);
      setRecognitionApplied(false);
      setRecognitionError("识别结果与当前业务项目或合同方向不一致，请重新识别。");
      return;
    }
    const formName = CONTRACT_RECOGNITION_FORM_FIELDS[fieldName];
    const value = recognitionFieldValues[fieldName] ?? contractRecognition.fields[fieldName]?.value;
    if (!formName || !value) return;
    if (usesLineEditor && (fieldName === "quantity" || fieldName === "quantityUnit" || fieldName === "unitPrice" || fieldName === "totalAmount" || fieldName === "taxRate")) {
      setContractProductLines((current) => {
        const rows = current[direction].length ? [...current[direction]] : [createEmptyContractLine()];
        const first = { ...rows[0]! };
        if (fieldName === "quantity") first.quantity = value;
        else if (fieldName === "quantityUnit") first.quantityUnit = value;
        else if (fieldName === "unitPrice") { first.pricingMode = "unit_price"; first.unitPrice = value; }
        else if (fieldName === "totalAmount") { first.pricingMode = "total_amount"; first.totalAmount = value; }
        else if (fieldName === "taxRate") first.taxRate = value;
        rows[0] = first;
        return { ...current, [direction]: rows };
      });
    } else {
      setForm((current) => ({
        ...current,
        ...(fieldName === "unitPrice" ? { pricingMode: "unit_price" } : fieldName === "totalAmount" ? { pricingMode: "total_amount" } : {}),
        [formName]: value,
        ...(usesLineEditor && fieldName === "executionStartDate" && !current.effectiveDate ? { effectiveDate: value } : {}),
        ...(usesLineEditor && fieldName === "executionEndDate" && !current.expiryDate ? { expiryDate: value } : {}),
      }));
    }
    setRecognitionApplied(false);
    setRecognitionAppliedFields((current) => new Set(current).add(fieldName));
    notify(`已填入${CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}`, "success");
  };
  const recognitionPartyLabel = form.contractDirection === "purchase" ? "供应商往来主体" : "客户往来主体";
  const recognizedIdentitySuggestions = contractRecognition ? [
    { key: "first" as const, name: recognitionFieldValues.ownEntityName ?? contractRecognition.fields.ownEntityName.value, taxId: recognitionFieldValues.ownEntityTaxId ?? contractRecognition.fields.ownEntityTaxId.value, sourceText: contractRecognition.fields.ownEntityName.sourceText, confidence: contractRecognition.fields.ownEntityName.confidence },
    { key: "second" as const, name: recognitionFieldValues.counterpartyName ?? contractRecognition.fields.counterpartyName.value, taxId: recognitionFieldValues.counterpartyTaxId ?? contractRecognition.fields.counterpartyTaxId.value, sourceText: contractRecognition.fields.counterpartyName.sourceText, confidence: contractRecognition.fields.counterpartyName.confidence },
  ] : [];
  const changeRecognitionIdentityTarget = (key: "first" | "second", target: "ownEntity" | "party") => {
    const otherKey = key === "first" ? "second" : "first";
    setRecognitionIdentityTargets({ [key]: target, [otherKey]: target === "ownEntity" ? "party" : "ownEntity" } as Record<"first" | "second", "ownEntity" | "party">);
    setRecognitionIdentitySelections({ first: "", second: "" });
  };
  const confirmRecognizedIdentity = (key: "first" | "second") => {
    const target = recognitionIdentityTargets[key];
    const selectedId = recognitionIdentitySelections[key];
    if (!selectedId) return;
    set(target === "ownEntity" ? "ownEntityId" : "contractPartyId")(selectedId);
    notify(`已确认填入${target === "ownEntity" ? "我方签约主体" : recognitionPartyLabel}`, "success");
  };
  const beginRecognizedIdentityCreate = (_key: "first" | "second", _suggestion: { name: string | null; taxId: string | null }, target: "ownEntity" | "party") => {
    if (target === "ownEntity") {
      openFolioCreateModal({
        table: "own_entities",
        onCreated: async (sourceId) => {
          setOwnEntities(await richerApi.ownEntities());
          set("ownEntityId")(sourceId);
          notify("我方主体已写入 Folio 并自动填入", "success");
        },
      });
      return;
    }
    const role: FolioCreateRole = form.contractDirection === "purchase" ? "供应商" : "客户";
    openFolioCreateModal({
      table: "parties",
      role,
      onCreated: async (sourceId) => {
        setParties(await richerApi.parties());
        set("contractPartyId")(sourceId);
        notify(`${role}已写入 Folio 并自动填入`, "success");
      },
    });
  };
  const submitWorkflowDraft = async () => {
    if (pendingAttachmentCount) throw new ApiError("还有附件未上传成功，请重试或移除后再完成录入。已填写内容可以保存草稿。", 409);
    if (selection.kind === "legalContract" || (selection.kind === "contractRevision" && selection.contract?.status === "draft" && !selection.document)) {
      setShowContractValidation(true);
      validatedContractLines();
      const requireContractNumber = selection.kind === "contractRevision";
      if (!required("ownEntityId", "contractPartyId") || (requireContractNumber && !required("contractNumber"))) throw new ApiError(`请补齐${requireContractNumber ? "合同编号、" : ""}我方签约主体和往来主体；未完成时可保存草稿。`, 400);
      if (selection.kind === "legalContract" && currentDraftAttachments.length === 0) throw new ApiError("请上传合同附件；文件还没准备好时可以先保存草稿。", 400);
    }
    const action = workflowDraftSubmitAction(selection);
    const acceptsPrimary = ["revise_legal_contract", "create_execution_basis", "create_other_cost", "reconcile_other_cost"].includes(action);
    const needsPrimary = selection.kind === "executionBasis" || selection.kind === "otherCostReconcile" || (selection.kind === "otherCost" && form.costEntryType === "actual") || (action === "revise_legal_contract" && (Boolean(selection.document) || form.amendmentType === "content_update" || form.amendmentType === "renewal"));
    if (needsPrimary && !selectedDraftAttachment) throw new ApiError("请选择本次录入的主凭证，作为金额或修订的依据。", 400);
    const result = await inputDraft.submit(action, currentDraftAttachments.map(attachment => ({ attachmentId: attachment.id, usage: acceptsPrimary && attachment.id === selectedDraftAttachment?.id ? "primary_evidence" : "formal_document" })));
    if (selection.kind === "legalContract" && onContractRegistered) { onContractRegistered(result.draft); return; }
    onSaved(result.replayed ? "已确认上次提交成功，未重复创建记录。" : selection.kind === "legalContract" ? "合同和附件已保存，可在合同与价格中继续核对并启用。" : "录入和附件已保存，业务数据已更新。");
  };
  const saveContractSide = async () => {
    if (draftEnabled) {
      setError(""); setSaving(true);
      try { await submitWorkflowDraft(); } catch (cause) { setError(errorMessage(cause)); } finally { setSaving(false); }
      return;
    }
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId;
    const contractFile = contractFiles[direction];
    setError("");
    setShowContractValidation(true);
    try {
      const lines = validatedContractLines();
      const productIds = lines.map((line) => line.productId);
      if (!contractFile) throw new ApiError("请先上传合同文件。", 400);
      if (!required("ownEntityId", "contractPartyId")) throw new ApiError(`请完整填写我方签约主体和${form.contractDirection === "purchase" ? "供应商" : "客户往来主体"}。`, 400);
      setSaving(true);
      setContractSaveStatus((current) => ({ ...current, [direction]: "saving" }));
      const commonTaxBasis = isPerProductTerms ? consensusLineValue(lines.map((line) => line.taxBasis)) : (form.taxBasis ? form.taxBasis as "tax_inclusive" | "tax_exclusive" : undefined);
      const commonPriceBasis = isPerProductTerms ? consensusLineValue(lines.map((line) => line.priceBasis)) : (form.priceBasis ? form.priceBasis as "delivered" | "ex_works" : undefined);
      const commonTradeTerm = isPerProductTerms ? consensusLineValue(lines.map((line) => line.tradeTerm)) : (form.tradeTerm ? form.tradeTerm as import("../api").TradeTerm : undefined);
      const commonPaymentDays = isPerProductTerms ? consensusLineValue(lines.map((line) => line.paymentDays)) : (form.paymentDays !== "" ? Number(form.paymentDays) : undefined);
      const contract = await richerApi.createLegalContract({
        dealId: dealId || null,
        direction,
        contractStructure: form.documentNature === "framework" ? "framework" : (hasPricedContractLine ? "complete" : "framework"),
        ...(form.documentNature ? { documentNature: form.documentNature as import("../api").ContractDocumentNature } : {}),
        ...(form.contractTitle.trim() ? { title: form.contractTitle.trim() } : {}),
        contractNumber: form.contractNumber,
        productIds,
        lines,
        ownEntityId: form.ownEntityId,
        partyId: form.contractPartyId,
        ...(form.currency ? { currency: form.currency as Currency } : {}),
        ...(commonTaxBasis ? { taxBasis: commonTaxBasis } : {}),
        ...(commonPriceBasis ? { priceBasis: commonPriceBasis } : {}),
        ...(commonTradeTerm ? { tradeTerm: commonTradeTerm } : {}),
        ...(commonPaymentDays !== undefined ? { paymentDays: commonPaymentDays } : {}),
        ...(form.effectiveDate || form.start ? { executionStartDate: form.effectiveDate || form.start } : {}),
        ...(form.expiryDate || form.end ? { executionEndDate: form.expiryDate || form.end } : {}),
        signedDate: form.signedDate || undefined,
        effectiveDate: form.effectiveDate || undefined,
        expiryDate: form.expiryDate || undefined,
      });
      if (contractFile) {
        const documentType = contractDocumentTypes[direction];
        const documentKind = recognitionDocumentKind(documentType);
        try {
          await richerApi.uploadDocument({ fileName: contractFile.name, mimeType: contractFile.type || "application/octet-stream", base64: await fileToBase64(contractFile), linkedType: "legal_contract", linkedId: contract.id, documentKind });
        } catch (cause) {
          setContractSaveStatus((current) => ({ ...current, [direction]: "saved_missing_attachment" }));
          setError(`合同草稿已保存，但${RECOGNITION_DOCUMENT_TYPE_LABELS[documentType]}上传失败：${errorMessage(cause)}。请从合同台账重试上传。`);
          return;
        }
        setContractSaveStatus((current) => ({ ...current, [direction]: documentKind === "main_contract" ? "saved" : "saved_missing_attachment" }));
      }
      setContractDrafts((current) => ({ ...current, [direction]: form }));
      const savedFile = contractFiles[direction];
      const hasMainContract = savedFile ? recognitionDocumentKind(contractDocumentTypes[direction]) === "main_contract" : false;
      onSaved(`${direction === "purchase" ? "采购" : "销售"}合同草稿已保存${hasMainContract ? "" : "，正式合同文件（主件）待补"}。可继续为该业务新增其他合同。`);
    } catch (cause) {
      setContractSaveStatus((current) => ({ ...current, [direction]: "idle" }));
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const createInlineCategory = async () => {
    setError("");
    try {
      setInlineSaving(true);
      const category = await richerApi.createCategory(newCategory);
      setCategories((current) => [...current, category]);
      set("productCategoryId")(category.id);
      setNewCategory("");
      setAddingCategory(false);
      notify("品类已新建", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const saveInlineTaxRate = () => {
    const value = newTaxRate.trim();
    if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value) || Number(value) > 100) {
      setError("增值税率请输入 0 至 100 之间、最多两位小数的百分比。");
      return;
    }
    set((selection.kind === "legalContract" || selection.kind === "contractRevision") ? "taxRate" : addingTaxRate === "purchase" ? "purchaseTaxRate" : "saleTaxRate")(String(Number(value)));
    setAddingTaxRate(null);
    setNewTaxRate("");
    setError("");
  };
  const toggleGroupContract = (contractId: string) => {
    setSelectedGroupContractIds((current) => {
      const exists = current.includes(contractId);
      const next = exists ? current.filter((id) => id !== contractId) : [...current, contractId];
      if (!exists && !form.customerGroupId) {
        const contract = boot.legalContracts.find((c) => c.id === contractId);
        const partyGroup = contract ? parties.find((p) => p.id === contract.partyId)?.customerGroupId : null;
        if (partyGroup) setForm((prev) => (prev.customerGroupId ? prev : { ...prev, customerGroupId: partyGroup }));
      }
      return next;
    });
  };
  const removeDeal = () => { if (selection.deal) openDelete({ kind: "deals", id: selection.deal.id, name: selection.deal.code }); };
  const inlineTaxRateEditor = addingTaxRate ? (
    <div className="richer-inline-create">
      <Field label={`新增${selection.kind === "legalContract" || selection.kind === "contractRevision" ? "合同" : addingTaxRate === "purchase" ? "采购" : "销售"}增值税率（%）`} required inputMode="decimal" value={newTaxRate} onChange={setNewTaxRate} />
      <Button disabled={!newTaxRate.trim()} onClick={saveInlineTaxRate}>添加增值税率</Button>
    </div>
  ) : null;
  const inlineQuantityUnitEditor = addingQuantityUnit ? (
    <div className="richer-inline-create">
      <Field label="新增数量单位" required maxLength={40} value={newQuantityUnit} onChange={setNewQuantityUnit} />
      <Button disabled={!newQuantityUnit.trim()} onClick={() => { set("quantityUnit")(newQuantityUnit.trim()); setAddingQuantityUnit(false); setNewQuantityUnit(""); }}>使用此单位</Button>
    </div>
  ) : null;
    return { addContractLineRow, addingCategory, addingTaxRate, aiPopoverOpen, applyContractRecognition, applyExecutionOrderField, applyExecutionOrderRecognition, applyRecognizedField, beginRecognizedIdentityCreate, bindFolioDirect, boot, businessPortfolios, businessPortfolioOptions, carrierOptionsWithFolio, changeRecognitionIdentityTarget, chooseContractBusinessPortfolio, chooseContractDeal, chooseOwnEntity, chooseParty, clearFolioBinding, confirm, confirmDialog, confirmRecognizedIdentity, contractBusinessPortfolioOptions, contractCommercialPayload, contractDealOptions, contractDocumentTypes, contractFiles, contractLineRows, contractProductEditor, contractRecognition, contractSaveStatus, createInlineCategory, creatingBusinessPortfolio, creatingDeal, currentDraftAttachments, customerGroupOptions, customerGroups, contractCustomerGroup, contractCustomerGroupHint, customerPartyOptions, dealOptions, deals, displayFolioCode, draftEnabled, draftFolioReferences, duplicateContract, error, executionBasisOptions, executionOptions, executionOrderAppliedFields, executionOrderDirection, executionOrderFile, executionOrderRecognition, feedbackAction, file, folioBinding, folioBindingGeneration, folioCreate, form, groupContractDirection, groupContractSearch, handleInlineDealCreated, handleInlinePortfolioCreated, hasPricedContractLine, inlineQuantityUnitEditor, inlineSaving, inlineTaxRateEditor, inputDraft, isPerProductTerms, linkedOptions, missingContractField, newCategory, onClose, onOpenContract, onSaved, openFolioCreateModal, ownEntityOptions, ownEntityOptionsWithFrozen, ownerOptions, pendingAttachmentCount, productOptions, products, quantityUnitOptions, recognitionApplied, recognitionAppliedFields, recognitionDirectCosts, recognitionError, recognitionFieldValues, recognitionIdentitySelections, recognitionIdentityTargets, recognitionPartyLabel, recognitionRequestIdRef, recognizeContract, recognizeExecutionOrder, recognizedIdentitySuggestions, recognizing, removeContractLineRow, removeDeal, required, saveContractSide, saving, selectFromFolio, selectedContractDeal, selectedContractLines, selectedContractProductIds, selectedDraftAttachment, selectedExecutionIds, selectedGroupContractIds, selectedProductCategory, selectedPurchaseBasis, selection, set, setAddingQuantityUnit, setAddingTaxRate, setAiPopoverOpen, setContractDocumentTypes, setContractDrafts, setContractFiles, setContractProductIds, setContractRecognition, setCreatingBusinessPortfolio, setCreatingDeal, setCustomerGroups, setError, setExecutionOrderAppliedFields, setExecutionOrderDirection, setExecutionOrderFile, setExecutionOrderRecognition, setFeedbackAction, setFile, setFolioCreate, setForm, setGroupContractDirection, setGroupContractSearch, setNewCategory, setOwnEntities, setParties, setPendingAttachmentCount, setProducts, setRecognitionApplied, setRecognitionAppliedFields, setRecognitionDirectCosts, setRecognitionError, setRecognitionFieldValues, setRecognitionIdentitySelections, setRecognizing, setSaving, setSelectedExecutionIds, setSelectedGroupContractIds, setSharedContractDealId, setShowContractValidation, sharedContractDealId, submitWorkflowDraft, supplierOptions, supplierOptionsWithFolio, switchCommercialTermsScope, switchContractDirection, taxRateOptions, toggleGroupContract, updateContractLineRow, validatedContractLines, validatedContractProductIds };
}
