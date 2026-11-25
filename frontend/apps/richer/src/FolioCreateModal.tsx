import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@trada/ui/controls";
import { Stack } from "@trada/ui/layout";
import { ErrorState, LoadingState } from "@trada/ui/states";
import { Modal, ModalActions } from "@trada/ui/surfaces";
import { richerApi } from "./api";
import { errorMessage } from "./errorMessage";
import { folioEmbedCreateUrl, folioOrigin, type RicherBindingTable } from "./folioNavigation";

export type FolioCreateRole = "客户" | "供应商" | "物流商";

export type FolioCreateModalProps = {
  table: RicherBindingTable | null;
  role?: FolioCreateRole;
  title?: string;
  onClose: () => void;
  onCreated: (sourceId: string) => Promise<void> | void;
};

type CreatedRecordPayload = {
  id: string;
  kind: string;
  version: number;
  code?: string | null;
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

function createHostTicket() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `folio-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function FolioCreateModal({ table, role, title, onClose, onCreated }: FolioCreateModalProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [ticket, setTicket] = useState(() => createHostTicket());
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [pendingRecord, setPendingRecord] = useState<CreatedRecordPayload | null>(null);
  const [frameHeight, setFrameHeight] = useState<number | null>(null);

  useEffect(() => {
    if (!table) return;
    setTicket(createHostTicket());
    setSyncing(false);
    setSyncError("");
    setPendingRecord(null);
    setFrameHeight(null);
  }, [table, role]);

  const iframeSrc = useMemo(
    () => (table ? folioEmbedCreateUrl(table, { hostTicket: ticket, role }) : ""),
    [table, ticket, role],
  );

  const finalizeRecord = useCallback(async (targetTable: RicherBindingTable, record: CreatedRecordPayload) => {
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
        setSyncError(`已写入 Folio 资料库，但尚缺 ${missing}，暂不可立即选用。请补齐后再试。`);
        return;
      }
      await onCreated(ensured.sourceRecordId);
      onClose();
    } catch (cause) {
      setSyncError(errorMessage(cause, "已写入 Folio，但同步到当前页面失败，请点击重试。"));
    } finally {
      setSyncing(false);
    }
  }, [onClose, onCreated]);

  useEffect(() => {
    if (!table) return;
    const expectedOrigin = new URL(folioOrigin()).origin;
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== expectedOrigin) return;
      const frameWindow = iframeRef.current?.contentWindow;
      if (frameWindow && event.source !== frameWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object" || data.ticket !== ticket) return;
      if (data.type === "folio:embed-close") {
        if (!syncing) onClose();
        return;
      }
      if (data.type === "folio:embed-resize") {
        if (typeof data.height === "number" && Number.isFinite(data.height) && data.height > 0) {
          setFrameHeight(Math.ceil(data.height));
        }
        return;
      }
      if (data.type === "folio:embed-created") {
        const record = data.record as CreatedRecordPayload | undefined;
        if (!record || typeof record.id !== "string" || typeof record.version !== "number") return;
        setPendingRecord(record);
        void finalizeRecord(table, record);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [table, ticket, syncing, onClose, finalizeRecord]);

  if (!table) return null;

  const resolvedTitle = modalTitleFor(table, role, title);

  return (
    <Modal
      open
      className="richer-folio-create-modal"
      title={resolvedTitle}
      closeOnEscape={!syncing}
      hideCloseButton={syncing}
      onClose={onClose}
    >
      <Stack compact>
        <p className="richer-guidance">保存后直接写入 Folio 资料库，并在当前页面立即可用。</p>
        {syncing ? (
          <LoadingState message="已写入 Folio，正在回填到当前页面…" />
        ) : syncError ? (
          <Stack compact>
            <ErrorState title="同步未完成" message={syncError} />
            <ModalActions align="end">
              {pendingRecord ? (
                <Button variant="primary" onClick={() => void finalizeRecord(table, pendingRecord)}>重试同步</Button>
              ) : null}
              <Button onClick={onClose}>关闭</Button>
            </ModalActions>
          </Stack>
        ) : (
          <iframe
            ref={iframeRef}
            className="richer-folio-create-modal__frame"
            src={iframeSrc}
            style={frameHeight !== null ? { height: `${frameHeight}px` } : undefined}
            title={resolvedTitle}
          />
        )}
      </Stack>
    </Modal>
  );
}
