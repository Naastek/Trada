import { type KeyboardEvent } from "react";
import { ApiError,fileToBase64,richerApi,type Currency,type ExecutionBasis,type LinkedType } from "../api";
import { type ModalKind } from "../workflowTypes";
import { errorMessage } from "../workspaceModel";
import { useWorkflowModalState } from "./useWorkflowModalState";

export function useWorkflowModalContent(props: Parameters<typeof useWorkflowModalState>[0]) {
  const state = useWorkflowModalState(props);
  if (!state) return null;
  const { addContractLineRow, addingCategory, addingTaxRate, aiPopoverOpen, applyContractRecognition, applyExecutionOrderField, applyExecutionOrderRecognition, applyRecognizedField, beginRecognizedIdentityCreate, bindFolioDirect, boot, businessPortfolios, businessPortfolioOptions, carrierOptionsWithFolio, changeRecognitionIdentityTarget, chooseContractBusinessPortfolio, chooseContractDeal, chooseOwnEntity, chooseParty, clearFolioBinding, confirm, confirmDialog, confirmRecognizedIdentity, contractBusinessPortfolioOptions, contractDealOptions, contractDocumentTypes, contractFiles, contractLineRows, contractProductEditor, contractRecognition, contractSaveStatus, createInlineCategory, creatingBusinessPortfolio, creatingDeal, currentDraftAttachments, customerGroupOptions, customerGroups, contractCustomerGroup, contractCustomerGroupHint, customerPartyOptions, dealOptions, deals, displayFolioCode, draftEnabled, draftFolioReferences, duplicateContract, error, executionBasisOptions, executionOptions, executionOrderAppliedFields, executionOrderDirection, executionOrderFile, executionOrderRecognition, feedbackAction, file, folioBinding, folioBindingGeneration, folioCreate, form, groupContractDirection, groupContractSearch, handleInlineDealCreated, handleInlinePortfolioCreated, hasPricedContractLine, inlineQuantityUnitEditor, inlineSaving, inlineTaxRateEditor, inputDraft, isPerProductTerms, linkedOptions, missingContractField, newCategory, onClose, onOpenContract, onSaved, openFolioCreateModal, ownEntityOptions, ownEntityOptionsWithFrozen, ownerOptions, pendingAttachmentCount, productOptions, products, quantityUnitOptions, recognitionApplied, recognitionAppliedFields, recognitionDirectCosts, recognitionError, recognitionFieldValues, recognitionIdentitySelections, recognitionIdentityTargets, recognitionPartyLabel, recognitionRequestIdRef, recognizeContract, recognizeExecutionOrder, recognizedIdentitySuggestions, recognizing, removeContractLineRow, removeDeal, required, saveContractSide, saving, selectFromFolio, selectedContractDeal, selectedContractLines, selectedContractProductIds, selectedDraftAttachment, selectedExecutionIds, selectedGroupContractIds, selectedProductCategory, selectedPurchaseBasis, selection, set, setAddingQuantityUnit, setAddingTaxRate, setAiPopoverOpen, setContractDocumentTypes, setContractDrafts, setContractFiles, setContractProductIds, setContractRecognition, setCreatingBusinessPortfolio, setCreatingDeal, setCustomerGroups, setError, setExecutionOrderAppliedFields, setExecutionOrderDirection, setExecutionOrderFile, setExecutionOrderRecognition, setFeedbackAction, setFile, setFolioCreate, setForm, setGroupContractDirection, setGroupContractSearch, setNewCategory, setOwnEntities, setParties, setPendingAttachmentCount, setProducts, setRecognitionApplied, setRecognitionAppliedFields, setRecognitionDirectCosts, setRecognitionError, setRecognitionFieldValues, setRecognitionIdentitySelections, setRecognizing, setSaving, setSelectedExecutionIds, setSelectedGroupContractIds, setSharedContractDealId, setShowContractValidation, sharedContractDealId, submitWorkflowDraft, supplierOptions, supplierOptionsWithFolio, switchCommercialTermsScope, switchContractDirection, taxRateOptions, toggleGroupContract, updateContractLineRow, validatedContractLines, validatedContractProductIds } = state;
  const consensusLine = <T,>(values: Array<T | null | undefined>): T | undefined => {
    if (!values.length) return undefined;
    const first = values[0];
    if (first === null || first === undefined) return undefined;
    return values.every((value) => value === first) ? first : undefined;
  };
const save = async () => {
    setError("");
    try {
      setSaving(true);
      if ((selection.kind === "deal" || selection.kind === "dealEdit") && selectedGroupContractIds.length === 0)
        throw new ApiError("合同归组必须包含至少一份合同，请勾选要归入的合同。", 400);
      if (draftEnabled) { await submitWorkflowDraft(); return; }
      if (selection.kind === "deal") {
        if (!required("customerGroupId", "name") || (boot.capabilities.assignDealOwners && !required("ownerAuthUserId")))
          throw new ApiError("请选择往来集团、填写合同归组名称并指定负责人。", 400);
        if (selectedGroupContractIds.length === 0)
          throw new ApiError("合同归组必须包含至少一份合同，请勾选要归入的合同。", 400);
        const resolvedTradeType = form.tradeType === "__custom__" ? form.tradeTypeCustom.trim() : form.tradeType.trim();
        await richerApi.createDeal({
          customerGroupId: form.customerGroupId,
          name: form.name.trim(),
          tradeType: resolvedTradeType || null,
          contractIds: selectedGroupContractIds,
          ownerAuthUserId: boot.capabilities.assignDealOwners
            ? form.ownerAuthUserId
            : undefined,
        });
      }
      if (selection.kind === "dealEdit") {
        const needsCustomerBinding = Boolean(selection.deal && !selection.deal.customerGroupId && boot.capabilities.manageMasterData);
        if (!selection.deal || !required("name") || (needsCustomerBinding && !required("customerGroupId")) || (boot.capabilities.assignDealOwners && !required("ownerAuthUserId")))
          throw new ApiError("请完整填写合同归组名称及必填信息。", 400);
        if (selectedGroupContractIds.length === 0)
          throw new ApiError("合同归组必须包含至少一份合同。", 400);
        const resolvedTradeType = form.tradeType === "__custom__" ? form.tradeTypeCustom.trim() : form.tradeType.trim();
        await richerApi.updateDeal(selection.deal.id, {
          ...(needsCustomerBinding ? { customerGroupId: form.customerGroupId } : {}),
          name: form.name.trim(),
          tradeType: resolvedTradeType || null,
          contractIds: selectedGroupContractIds,
          ...(boot.capabilities.assignDealOwners ? { ownerAuthUserId: form.ownerAuthUserId } : {}),
        });
      }
      if (selection.kind === "contractGroupAssign") {
        if (!selection.contract) throw new ApiError("合同不存在。", 404);
        await richerApi.assignLegalContractDeal(selection.contract.id, form.dealId || null);
      }
      if (selection.kind === "contractLines") {
        if (!selection.contract) throw new ApiError("合同不存在。", 404);
        const validLines = contractLineRows.filter((row) => row.productId.trim());
        if (!validLines.length) throw new ApiError("请至少维护一条产品报价明细。", 400);
        await richerApi.upsertContractLines(selection.contract.id, {
          mode: selection.contract.status === "draft" ? "replace" : "quote_update",
          lines: validLines.map((row) => ({
            ...(row.id ? { id: row.id } : {}),
            productId: row.productId,
            quantity: row.quantity.trim() || null,
            quantityUnit: row.quantityUnit.trim() || null,
            unitWeightKg: row.unitWeightKg.trim() || null,
            pricingMode: row.pricingMode,
            unitPrice: row.pricingMode === "unit_price" ? (row.unitPrice.trim() || null) : null,
            totalAmount: row.pricingMode === "total_amount" ? (row.totalAmount.trim() || null) : null,
            taxRate: row.taxRate.trim() || null,
            taxBasis: (row.taxBasis.trim() || null) as "tax_inclusive" | "tax_exclusive" | null,
            tradeTerm: (row.tradeTerm.trim() || null) as import("../api").TradeTerm | null,
            priceBasis: (row.priceBasis.trim() || null) as "delivered" | "ex_works" | null,
            paymentDays: row.paymentDays.trim() !== "" ? Number(row.paymentDays.trim()) : null,
            validFrom: row.validFrom.trim() || null,
            validTo: row.validTo.trim() || null,
            changeReason: row.changeReason.trim(),
          })),
          ...(file ? {
            fileName: file.name,
            mimeType: file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg"),
            base64: await fileToBase64(file),
            documentKind: "quotation" as const,
          } : {}),
        });
      }
      if (selection.kind === "legalContract") {
        setShowContractValidation(true);
        const dealId = selection.deal?.id || form.dealId || null;
        const lines = validatedContractLines();
        const productIds = lines.map((line) => line.productId);
        if (!required("ownEntityId", "contractPartyId")) throw new ApiError(`请完整填写我方签约主体和${form.contractDirection === "purchase" ? "供应商" : "客户往来主体"}。`, 400);
        const commonTaxBasis = isPerProductTerms ? consensusLine(lines.map((line) => line.taxBasis)) : (form.taxBasis ? form.taxBasis as "tax_inclusive" | "tax_exclusive" : undefined);
        const commonPriceBasis = isPerProductTerms ? consensusLine(lines.map((line) => line.priceBasis)) : (form.priceBasis ? form.priceBasis as "delivered" | "ex_works" : undefined);
        const commonTradeTerm = isPerProductTerms ? consensusLine(lines.map((line) => line.tradeTerm)) : (form.tradeTerm ? form.tradeTerm as import("../api").TradeTerm : undefined);
        const commonPaymentDays = isPerProductTerms ? consensusLine(lines.map((line) => line.paymentDays)) : (form.paymentDays !== "" ? Number(form.paymentDays) : undefined);
        await richerApi.createLegalContract({
          dealId,
          direction: form.contractDirection as "purchase" | "sale",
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
      }
      if (selection.kind === "contractLink") {
        if (!selection.contract || !required("counterpartContractId")) throw new ApiError("请选择要绑定的对向合同。", 400);
        await richerApi.createContractLink(selection.contract.direction === "purchase"
          ? { purchaseContractId: selection.contract.id, saleContractId: form.counterpartContractId }
          : { purchaseContractId: form.counterpartContractId, saleContractId: selection.contract.id });
      }
      if (selection.kind === "contractRevision") {
        setShowContractValidation(true);
        if (!selection.contract) throw new ApiError("合同不存在。", 404);
        const editingDraft = !selection.document && selection.contract.status === "draft";
        if (editingDraft) {
          const lines = validatedContractLines();
          const productIds = lines.map((line) => line.productId);
          if (!required("contractNumber", "ownEntityId", "contractPartyId")) throw new ApiError(`请完整填写合同编号、我方签约主体和${form.contractDirection === "purchase" ? "供应商" : "客户往来主体"}。`, 400);
          const commonTaxBasis = isPerProductTerms ? consensusLine(lines.map((line) => line.taxBasis)) : (form.taxBasis ? form.taxBasis as "tax_inclusive" | "tax_exclusive" : undefined);
          const commonPriceBasis = isPerProductTerms ? consensusLine(lines.map((line) => line.priceBasis)) : (form.priceBasis ? form.priceBasis as "delivered" | "ex_works" : undefined);
          const commonTradeTerm = isPerProductTerms ? consensusLine(lines.map((line) => line.tradeTerm)) : (form.tradeTerm ? form.tradeTerm as import("../api").TradeTerm : undefined);
          const commonPaymentDays = isPerProductTerms ? consensusLine(lines.map((line) => line.paymentDays)) : (form.paymentDays !== "" ? Number(form.paymentDays) : undefined);
          await richerApi.updateDraftLegalContract(selection.contract.id, {
            contractNumber: form.contractNumber,
            ...(form.documentNature ? { documentNature: form.documentNature as import("../api").ContractDocumentNature } : {}),
            ...(form.contractTitle.trim() ? { title: form.contractTitle.trim() } : {}),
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
        } else {
        if (!required("contractNumber", "changeReason")) throw new ApiError("请完整填写合同修订内容和原因。", 400);
        const productIds = validatedContractProductIds();
        if (selection.document) {
          if (!file) throw new ApiError("请选择新版正式合同文件（主件）。", 400);
          await richerApi.reviseLegalContract(selection.contract.id, { amendmentType: "administrative", changeReason: form.changeReason, contractNumber: form.contractNumber, productIds, fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file), documentKind: "main_contract" });
        } else {
          if ((form.amendmentType === "content_update" || form.amendmentType === "renewal") && !file) throw new ApiError("内容变更或续签必须选择报价单、补充协议或新版正式合同文件（主件）。", 400);
          await richerApi.reviseLegalContract(selection.contract.id, { amendmentType: form.amendmentType as "administrative" | "content_update" | "renewal", changeReason: form.changeReason, contractNumber: form.contractNumber, productIds, signedDate: form.signedDate || undefined, effectiveDate: form.effectiveDate || undefined, expiryDate: form.expiryDate || undefined, ...(file ? { fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file), documentKind: form.revisionDocumentKind as "main_contract" | "quotation" | "addendum" } : {}) });
        }
        }
      }
      if (selection.kind === "contractFile") {
        setShowContractValidation(true);
        if (!selection.contract || !file) throw new ApiError("请选择正式合同文件（主件）。", 400);
        if (selection.document && !required("changeReason")) throw new ApiError("更新主件必须填写变更原因。", 400);
        await richerApi.uploadDocument({ fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file), linkedType: "legal_contract", linkedId: selection.contract.id, documentKind: "main_contract", replacesDocumentId: selection.document?.id, changeReason: form.changeReason || undefined });
      }
      if (selection.kind === "executionBasis") {
        if (!selection.contract || !file || !required("basisNumber", "basisSourceType")) throw new ApiError("请填写执行依据编号并上传报价单、补充协议、合同正文或确认订单。", 400);
        const saveAsDraft = form.basisSaveMode === "draft";
        if (!saveAsDraft && (!required("quantity", "quantityUnit", "start", "end", "priceStartDate", "currency", "taxBasis", "taxRate", "priceBasis", "paymentDays") || !required(form.pricingMode === "total_amount" ? "totalAmount" : "unitPrice"))) throw new ApiError("完成执行依据前，请补齐数量、期间、价格、税率、账期和交付方式。", 400);
        if (form.basisPurpose === "price_change" && !required("targetBasisId", "priceStartDate")) throw new ApiError("请选择要调整的执行依据和新价生效日。", 400);
        await richerApi.createExecutionBasis(selection.contract.id, {
          basisNumber: form.basisNumber,
          sourceType: form.basisSourceType as ExecutionBasis["sourceType"],
          purpose: form.basisPurpose as ExecutionBasis["purpose"],
          targetBasisId: form.targetBasisId || undefined,
          quantity: form.quantity || undefined,
          quantityUnit: form.quantityUnit || undefined,
          validFrom: form.start || undefined,
          validTo: form.end || undefined,
          currency: form.currency as Currency,
          pricingMode: form.pricingMode as "unit_price" | "total_amount",
          ...(form.pricingMode === "total_amount" ? { totalAmount: form.totalAmount || undefined } : { unitPrice: form.unitPrice || undefined }),
          taxBasis: form.taxBasis as "tax_inclusive" | "tax_exclusive",
          taxRate: form.taxRate || undefined,
          priceBasis: form.priceBasis as "delivered" | "ex_works",
          paymentDays: form.paymentDays === "" ? undefined : Number(form.paymentDays),
          priceStartDate: form.priceStartDate || undefined,
          priceEndDate: form.priceEndDate || undefined,
          changeReason: form.changeReason || undefined,
          saveAsDraft,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
        });
      }
      if (selection.kind === "legalEvent") {
        if (!selection.contract || !file || !required("legalEventType", "lastExecutableDate", "reason")) throw new ApiError("请填写最后可执行日期和原因，并上传终止或解约证据。", 400);
        await richerApi.createContractLegalEvent(selection.contract.id, { eventType: form.legalEventType as "termination" | "rescission", lastExecutableDate: form.lastExecutableDate, reason: form.reason, fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file) });
      }
      if (selection.kind === "contractAmount") {
        if (!selection.contract || !required("amountType", "financialEffect", "amount", "currency", "occurredOn", "amountStatus", "reason")) throw new ApiError("请完整填写合同额外金额。", 400);
        await richerApi.createContractAmountItem(selection.contract.id, {
          legalEventId: form.legalEventId || undefined,
          amountType: form.amountType as "compensation" | "penalty" | "price_difference" | "discount_refund" | "termination_compensation" | "rescission_compensation" | "other",
          financialEffect: form.financialEffect as "increase_receivable" | "decrease_receivable" | "increase_payable" | "decrease_payable",
          amount: form.amount,
          currency: form.currency as Currency,
          occurredOn: form.occurredOn,
          expectedPaymentDate: form.expectedPaymentDate || undefined,
          status: form.amountStatus as "expected" | "confirmed" | "received" | "paid",
          reason: form.reason,
          notes: form.notes || undefined,
          ...(file ? { fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file) } : {}),
        });
      }
      if (selection.kind === "otherCost") {
        if ((!selection.contractLink && !selection.deal && !selection.contract) || !required("costType", "name", "currency", "costEntryType", "amount", "occurredOn")) throw new ApiError("请完整填写其他费用信息。", 400);
        if (form.costEntryType === "actual" && !file) throw new ApiError("登记实际成本必须上传对账单或费用凭证。", 400);
        const payload = {
          costType: form.costType as Parameters<typeof richerApi.createOtherCost>[1]["costType"],
          label: form.name,
          currency: form.currency as Currency,
          entryType: form.costEntryType as "estimate" | "actual",
          amount: form.amount,
          occurredOn: form.occurredOn,
          periodStart: form.periodStart || undefined,
          periodEnd: form.periodEnd || undefined,
          expectedPaymentDate: form.expectedPaymentDate || undefined,
          notes: form.notes || undefined,
          ...(file ? { fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file) } : {}),
        };
        if (selection.contractLink) {
          await richerApi.createOtherCost(selection.contractLink.id, payload);
        } else if (selection.contract) {
          await richerApi.createContractOtherCost(selection.contract.id, payload);
        } else if (selection.deal) {
          await richerApi.createDealOtherCost(selection.deal.id, payload);
        }
      }
      if (selection.kind === "otherCostReconcile") {
        if (!selection.otherCost || !file || !required("amount", "occurredOn")) throw new ApiError("请填写实际金额并上传对账单或费用凭证。", 400);
        await richerApi.reconcileOtherCost(selection.otherCost.id, {
          actualAmount: form.amount,
          occurredOn: form.occurredOn,
          expectedPaymentDate: form.expectedPaymentDate || undefined,
          notes: form.notes || undefined,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
        });
      }
      if (selection.kind === "execution") {
        if (!required("dealId", "purchaseExecutionBasisId", "saleExecutionBasisId", "executionDate", "quantity"))
          throw new ApiError("请选择业务对应的采购执行依据和销售执行依据，并完整填写订单。", 400);
        const execution = await richerApi.createExecution({
          dealId: form.dealId,
          purchaseExecutionBasisId: form.purchaseExecutionBasisId,
          saleExecutionBasisId: form.saleExecutionBasisId,
          executionDate: form.executionDate,
          quantity: form.quantity,
          reference: form.reference || undefined,
        });
        if (executionOrderFile) {
          try {
            await richerApi.uploadDocument({ fileName: executionOrderFile.name, mimeType: executionOrderFile.type || "application/octet-stream", base64: await fileToBase64(executionOrderFile), linkedType: "execution", linkedId: execution.id, documentKind: "order" });
          } catch (cause) {
            onSaved(`订单已登记，但附件上传失败：${errorMessage(cause)}。请在附件资料中补传该订单文件。`, "error");
            return;
          }
        }
      }
      if (selection.kind === "freight") {
        if (
          !required("carrierPartyId", "reference", "amount") ||
          selectedExecutionIds.length === 0
        )
          throw new ApiError("请完整填写运费单并至少选择一条执行记录。", 400);
        await richerApi.createFreightOrder({
          carrierPartyId: form.carrierPartyId,
          reference: form.reference,
          amount: form.amount,
          borneBy: form.borneBy as "company" | "supplier" | "customer",
          executionIds: selectedExecutionIds,
        });
      }
      if (selection.kind === "document") {
        if (!file || !required("linkedType", "linkedId"))
          throw new ApiError("请选择文件和真实关联对象。", 400);
        await richerApi.uploadDocument({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
          linkedType: form.linkedType as LinkedType,
          linkedId: form.linkedId,
          documentKind: form.linkedType === "settlement_period" ? "reconciliation_statement" : "supporting",
        });
      }
      onSaved("已保存。");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const title: Record<Exclude<ModalKind, null>, string> = {
    party: "新增往来主体",
    partyEdit: "编辑往来主体",
    customerGroup: "新增往来集团",
    customerGroupEdit: "编辑往来集团",
    businessPortfolio: "新建业务组",
    businessPortfolioEdit: "编辑业务组",
    ownEntity: "新增主体",
    ownEntityEdit: "编辑主体",
    category: "新增品类",
    categoryEdit: "编辑品类",
    product: "新增产品",
    productEdit: "编辑产品",
    deal: "新建合同归组",
    dealEdit: "编辑合同归组",
    legalContract: selection.deal ? "新增一份合同" : "录入合同电子档",
    contractDetails: "合同详情",
    contractRevision: "新增合同修订",
    contractLines: "录报价 / 调价",
    contractGroupAssign: "归组 / 调整所属合同组",
    contractLink: "建立背靠背关系",
    contractFile: "上传正式合同文件",
    executionBasis: "新增执行依据",
    legalEvent: "登记合同终止 / 解约",
    contractAmount: "登记合同额外金额",
    otherCost: selection.contract ? "记一笔合同费用" : "记一笔归组费用",
    otherCostReconcile: "登记实际成本并冲抵预估",
    execution: "登记订单",
    freight: "录入运费单",
    settlement: "创建结算周期",
    document: "上传资料",
    confirm: "确认结算版本",
    reopen: "重开结算期间",
    adjustment: "新增结算调整",
    lineage: "业财全链路透视",
  };
  const hasSavedContract = selection.kind === "legalContract" && (
    contractSaveStatus.purchase === "saved" ||
    contractSaveStatus.purchase === "saved_missing_attachment" ||
    contractSaveStatus.sale === "saved" ||
    contractSaveStatus.sale === "saved_missing_attachment"
  );
  const closeWorkflow = async (saveSelectedContract = false) => {
    setFeedbackAction("leave");
    if (!draftEnabled) { clearFolioBinding(); if (hasSavedContract) onSaved(""); else onClose(); return; }
    if (pendingAttachmentCount && !await confirm({ title: "保存字段并离开？", message: "已保存的字段和附件会保留。尚未上传成功的本机文件无法随草稿恢复，下次需要重新选择。", confirmLabel: "保存字段并离开" })) return;
    setSaving(true);
    try { if (inputDraft.dirty || inputDraft.draft || (saveSelectedContract && selection.kind === "execution" && (form.purchaseContractId || form.saleContractId))) await inputDraft.save(); clearFolioBinding(); onClose(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setSaving(false); }
  };
  const onContractTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, direction: "purchase" | "sale") => {
    const directions = ["purchase", "sale"] as const;
    const current = directions.indexOf(direction);
    const target = event.key === "Home" ? 0 : event.key === "End" ? directions.length - 1 : event.key === "ArrowRight" ? (current + 1) % directions.length : event.key === "ArrowLeft" ? (current - 1 + directions.length) % directions.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = directions[target]!;
    switchContractDirection(next);
    document.getElementById(`contract-tab-${next}`)?.focus();
  };
    return { addContractLineRow, addingCategory, addingTaxRate, aiPopoverOpen, applyContractRecognition, applyExecutionOrderField, applyExecutionOrderRecognition, applyRecognizedField, beginRecognizedIdentityCreate, bindFolioDirect, boot, businessPortfolios, businessPortfolioOptions, carrierOptionsWithFolio, changeRecognitionIdentityTarget, chooseContractBusinessPortfolio, chooseContractDeal, chooseOwnEntity, chooseParty, clearFolioBinding, closeWorkflow, confirmDialog, confirmRecognizedIdentity, contractBusinessPortfolioOptions, contractDealOptions, contractDocumentTypes, contractFiles, contractLineRows, contractProductEditor, contractRecognition, contractSaveStatus, createInlineCategory, creatingBusinessPortfolio, creatingDeal, currentDraftAttachments, customerGroupOptions, customerGroups, contractCustomerGroup, contractCustomerGroupHint, customerPartyOptions, dealOptions, deals, displayFolioCode, draftEnabled, draftFolioReferences, duplicateContract, error, executionBasisOptions, executionOptions, executionOrderAppliedFields, executionOrderDirection, executionOrderFile, executionOrderRecognition, feedbackAction, file, folioBinding, folioBindingGeneration, folioCreate, form, groupContractDirection, groupContractSearch, handleInlineDealCreated, handleInlinePortfolioCreated, hasPricedContractLine, inlineQuantityUnitEditor, inlineSaving, inlineTaxRateEditor, inputDraft, isPerProductTerms, linkedOptions, missingContractField, newCategory, onContractTabKeyDown, onOpenContract, openFolioCreateModal, ownEntityOptions, ownEntityOptionsWithFrozen, ownerOptions, pendingAttachmentCount, productOptions, products, quantityUnitOptions, recognitionApplied, recognitionAppliedFields, recognitionDirectCosts, recognitionError, recognitionFieldValues, recognitionIdentitySelections, recognitionIdentityTargets, recognitionPartyLabel, recognitionRequestIdRef, recognizeContract, recognizeExecutionOrder, recognizedIdentitySuggestions, recognizing, removeContractLineRow, removeDeal, save, saveContractSide, saving, selectFromFolio, selectedContractDeal, selectedContractLines, selectedContractProductIds, selectedDraftAttachment, selectedExecutionIds, selectedGroupContractIds, selectedProductCategory, selectedPurchaseBasis, selection, set, setAddingQuantityUnit, setAddingTaxRate, setAiPopoverOpen, setContractDocumentTypes, setContractDrafts, setContractFiles, setContractProductIds, setContractRecognition, setCreatingBusinessPortfolio, setCreatingDeal, setCustomerGroups, setError, setExecutionOrderAppliedFields, setExecutionOrderDirection, setExecutionOrderFile, setExecutionOrderRecognition, setFeedbackAction, setFile, setFolioCreate, setForm, setGroupContractDirection, setGroupContractSearch, setNewCategory, setOwnEntities, setParties, setPendingAttachmentCount, setProducts, setRecognitionApplied, setRecognitionAppliedFields, setRecognitionDirectCosts, setRecognitionError, setRecognitionFieldValues, setRecognitionIdentitySelections, setRecognizing, setSaving, setSelectedExecutionIds, setSelectedGroupContractIds, setSharedContractDealId, sharedContractDealId, supplierOptions, supplierOptionsWithFolio, switchCommercialTermsScope, switchContractDirection, taxRateOptions, title, toggleGroupContract, updateContractLineRow };
}
