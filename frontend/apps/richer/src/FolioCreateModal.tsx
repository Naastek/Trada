import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@trada/ui/controls";
import { Stack } from "@trada/ui/layout";
import { ErrorState, LoadingState } from "@trada/ui/states";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import {
  FolioRecordEditorModal,
  type FolioCatalogKey,
  type FolioRecord,
} from "../../../integrations/folioCatalog";
import { richerApi } from "./api";
import { errorMessage } from "./errorMessage";
import { type RicherBindingTable } from "./folioNavigation";
import { RICHER_TOAST_EVENT } from "./toast";

export type FolioCreateRole = "客户" | "供应商" | "物流商";

export type FolioCreateModalProps = {
  table: RicherBindingTable | null;
  role?: FolioCreateRole;
  title?: string;
  onClose: () => void;
  onCreated: (sourceId: string) => Promise<void> | void;
};

const CATALOG_KEY_BY_TABLE: Record<RicherBindingTable, FolioCatalogKey> = {
  customer_groups: "groups",
  own_entities: "entities",
  parties: "entities",
  products: "products",
};

const DEFAULT_TITLES: Record<RicherBindingTable, string> = {
  customer_groups: "新增往来集团",
  own_entities: "新增我方主体",
  parties: "新增往来主体",
  products: "新增产品",
};

function modalTitleFor(table: RicherBindingTable, role?: FolioCreateRole, customTitle?: string) {
  if (customTitle) return customTitle;
  if (table === "parties" && role === "客户") return "新增客户";
  if (table === "parties" && role === "供应商") return "新增供应商";
  if (table === "parties" && role === "物流商") return "新增物流商";
  return DEFAULT_TITLES[table];
}

export function FolioCreateModal({ table, role, title, onClose, onCreated }: FolioCreateModalProps) {
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [pendingRecord, setPendingRecord] = useState<FolioRecord | null>(null);
  const savedInSessionRef = useRef(false);

  useEffect(() => {
    if (!table) return;
    savedInSessionRef.current = false;
    setSyncing(false);
    setSyncError("");
    setPendingRecord(null);
  }, [table, role]);

  const initialFields = useMemo<Record<string, unknown> | undefined>(() => {
    if (table === "customer_groups") return { 角色: ["客户"] };
    if (table === "own_entities") return { 角色: ["我方"] };
    if (table === "parties") {
      if (role === "客户") return { 角色: ["客户"] };
      if (role === "供应商") return { 角色: ["供应商"], 供应商细分: ["货品"] };
      if (role === "物流商") return { 角色: ["供应商"], 供应商细分: ["物流"] };
      return undefined;
    }
    return undefined;
  }, [table, role]);

  const finalizeRecord = useCallback(async (targetTable: RicherBindingTable, record: FolioRecord) => {
    setSyncing(true);
    setSyncError("");
    try {
      const ensured = await richerApi.ensureFolioRecord({
        resource: targetTable,
        folioRecordId: record.id,
        recordVersion: record.version,
      });
      if (ensured.businessReady === false) {
        const missing = ensured.missingFields?.length ? ensured.missingFields.join("、") : "必填信息";
        setSyncError(`已写入共同资料，但尚缺 ${missing}，请补齐后再试。`);
        return;
      }
      await onCreated(ensured.sourceRecordId);
      onClose();
    } catch (cause) {
      setSyncError(errorMessage(cause, "资料已保存，但同步到当前页面失败，请点击重试。"));
    } finally {
      setSyncing(false);
    }
  }, [onClose, onCreated]);

  if (!table) return null;

  if (syncing || syncError) {
    return (
      <Modal
        mobilePresentation="sheet"
        open
        title={modalTitleFor(table, role, title)}
        closeOnEscape={!syncing}
        hideCloseButton={syncing}
        onClose={onClose}
      >
        <Stack compact>
          {syncing ? (
            <LoadingState motif="sync" message="正在同步资料到当前页面…" />
          ) : (
            <>
              <ErrorState title="同步未完成" message={syncError} />
              <ModalActions align="end">
                {pendingRecord ? (
                  <Button variant="primary" onClick={() => void finalizeRecord(table, pendingRecord)}>重试同步</Button>
                ) : null}
                <Button onClick={onClose}>关闭</Button>
              </ModalActions>
            </>
          )}
        </Stack>
      </Modal>
    );
  }

  return (
    <FolioRecordEditorModal
      open
      catalogKey={CATALOG_KEY_BY_TABLE[table]}
      initialFields={initialFields}
      toastEventName={RICHER_TOAST_EVENT}
      onClose={() => {
        if (!savedInSessionRef.current) onClose();
      }}
      onSaved={(record) => {
        savedInSessionRef.current = true;
        setPendingRecord(record);
        void finalizeRecord(table, record);
      }}
    />
  );
}
