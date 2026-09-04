# Stoka Domain Language

Stoka coordinates current inventory with future customer demand and inbound supply. Its language keeps physical stock facts separate from forecasts and file-format configuration.

## Language

**Inventory Import Template**:
An immutable, reusable interpretation of one inventory workbook format: its worksheets, field columns, quantity units, total-row policy, Product assignments, and Source Warehouse Label mappings. A changed rule is a new template, not an edit that rewrites earlier imports.
_Avoid_: Upload Preset, One-off Mapping

**AAStar Freight Forwarder Template**:
The initial Inventory Import Template shown to users as “AAStar 货代模板”. It is the default choice until an authorized user creates and selects another complete template.
_Avoid_: Hard-coded Parser

**Source Warehouse Label**:
The warehouse text supplied by an external workbook before it is resolved to exactly one active Stoka Warehouse. An unresolved or ambiguous label is a blocking import gap, not permission to guess, split, or duplicate inventory.
_Avoid_: Warehouse ID, Warehouse Name

**Inventory Balance Date**:
The business date as of which every quantity in one confirmed inventory import is stated. It belongs to the import event rather than to the reusable template.
_Avoid_: Upload Time, File Modification Date

**Inventory Import Preview**:
The validated, non-writing interpretation of the C-column current-stock portion of one “库存与在途明细” workbook under one Inventory Import Template and Inventory Balance Date. It is shown together with the weekly-arrival preview; confirmation is allowed only while the file, template, dates, and rules still match that preview.
_Avoid_: Dry Run Result detached from its inputs

**Inventory and Transit Workspace**:
The single operational workspace for current physical stock and future weekly arrivals. The historical inventory and shipment URLs both resolve here, but neither creates a separate data flow.
_Avoid_: Separate Inventory Screen and Shipment Screen

**Weekly Arrival Snapshot**:
A complete dated statement of forecast arrivals by Product, destination Warehouse and ISO Week. A later confirmed snapshot replaces the current forecast; earlier snapshots remain history.
_Avoid_: Vessel, Inventory Receipt

**Weekly Arrival**:
A positive tonnage expected at one Warehouse for one Product in one ISO Week. It becomes available for forecast fulfillment on that week's Sunday, without additional transport or clearance days.
_Avoid_: Customs Completion, Actual Stock Movement

**Original Plan Baseline**:
The customer-plan quantity received from its source at 100%. Amplification never changes this source quantity; the retired reserve-percentage field is read only for history and is not a second demand multiplier.
_Avoid_: Default 120% Plan, Permanent Safety Plan

**Remaining Plan Tail**:
For one Customer, Product and Warehouse, the future part of an Original Plan that remains after posted Orders take over through their latest shipment date. Only this tail can participate in a plan-amplification scenario.
_Avoid_: Whole Plan after an Order Exists, Order-duplicated Plan

**Shared Plan Amplification**:
A saved percentage for one Customer Plan, from 100.00% to 9999.99%, visible to every authorized colleague. It applies once to that plan's eligible Remaining Plan Tail in forecasts; extra tonnage equals `remaining × (percentage - 100%) / 100%`, without changing original plans, orders or physical inventory.
_Avoid_: Personal Scenario, Inventory Reserve Setting, Customer-wide Multiplier

**Adjusted Remaining Plan**:
The Remaining Plan Tail plus the additional quantity from Shared Plan Amplification. It is a forecast requirement, not physical stock, a stock reservation, or a new order.
_Avoid_: Stock on Hand, Reserved Stock

**Formal Calculation Freshness**:
The explicit indication that a derived calculation run uses current Shared Plan Amplification semantics. Older runs remain historical and stale until an authorized write or explicit recalculation creates a current result; reading must not repair them automatically.
_Avoid_: Silent Recalculation, Scenario Result as Formal Warning
