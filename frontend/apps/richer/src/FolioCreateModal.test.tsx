import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolioCreateModal } from "./FolioCreateModal";
import { folioOrigin } from "./folioNavigation";

describe("FolioCreateModal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("embeds Folio create form, immediately ensures created record, and calls onCreated with sourceRecordId", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({
        app: "richer",
        resource: "products",
        sourceTable: "products",
        sourceRecordId: "FOLIO-prd-1",
        folioRecordId: "rec-prd-1",
        recordVersion: 1,
        state: "active",
        businessReady: true,
        missingFields: [],
      }), { status: 200, headers: { "content-type": "application/json" } }),
    );

    const onCreated = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(<FolioCreateModal table="products" onClose={onClose} onCreated={onCreated} />);

    const iframe = screen.getByTitle("新增产品") as HTMLIFrameElement;
    const url = new URL(iframe.src);
    expect(url.searchParams.get("embed")).toBe("1");
    expect(url.searchParams.get("kind")).toBe("products");
    expect(url.searchParams.get("action")).toBe("create");
    const ticket = url.searchParams.get("hostTicket");
    expect(ticket).toBeTruthy();

    fireEvent(window, new MessageEvent("message", {
      origin: new URL(folioOrigin()).origin,
      source: iframe.contentWindow,
      data: {
        type: "folio:embed-created",
        ticket,
        record: { id: "rec-prd-1", kind: "products", version: 1, code: "PRD-001" },
      },
    }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("FOLIO-prd-1"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/trada/richer/api/folio-intake/ensure",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ resource: "products", folioRecordId: "rec-prd-1", recordVersion: 1 }),
      }),
    );
  });

  it("closes modal when Folio embed sends folio:embed-close", () => {
    const onClose = vi.fn();
    render(<FolioCreateModal table="parties" role="客户" onClose={onClose} onCreated={vi.fn()} />);

    const iframe = screen.getByTitle("新增客户") as HTMLIFrameElement;
    const url = new URL(iframe.src);
    expect(url.searchParams.get("usage")).toBe("往来主体");
    expect(url.searchParams.get("role")).toBe("客户");
    const ticket = url.searchParams.get("hostTicket");

    fireEvent(window, new MessageEvent("message", {
      origin: new URL(folioOrigin()).origin,
      source: iframe.contentWindow,
      data: { type: "folio:embed-close", ticket },
    }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("resizes iframe height when Folio embed sends folio:embed-resize", () => {
    render(<FolioCreateModal table="products" onClose={vi.fn()} onCreated={vi.fn()} />);

    const iframe = screen.getByTitle("新增产品") as HTMLIFrameElement;
    const url = new URL(iframe.src);
    const ticket = url.searchParams.get("hostTicket");

    fireEvent(window, new MessageEvent("message", {
      origin: new URL(folioOrigin()).origin,
      source: iframe.contentWindow,
      data: { type: "folio:embed-resize", ticket, height: 438 },
    }));

    expect(iframe.style.height).toBe("438px");
  });
});
