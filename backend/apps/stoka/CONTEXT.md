# Stoka Domain Language

Stoka（计划）coordinates current physical inventory with future customer demand and inbound supply inside a unified Core PostgreSQL workspace. All stock, transit, customer plan, and order inputs are maintained directly in Stoka's web adaptive matrix; legacy Excel import templates (including AAStar Freight Forwarder Template) and Feishu Bitable/Sheets synchronization are retired.

## Language

**Inventory Warehouse（库存仓）**:
A physical storage warehouse (port or own warehouse) holding stock on hand and receiving inbound weekly arrivals. Inventory Warehouses are strictly isolated from Customer Locations (`客户地点`) in Folio and FormDesk/Pacta and must never be merged or substituted for customer delivery addresses.
_Avoid_: Customer Location, Delivery Address, Source Warehouse Label

**Adaptive Inventory & Transit Matrix（库存与在途网页自适应矩阵）**:
The single web-native operational workspace for maintaining current physical stock balances and future weekly arrivals by Product and Inventory Warehouse. All edits commit directly to Core PostgreSQL with audit trails and trigger derived forecast recalculation.
_Avoid_: AAStar Freight Forwarder Template, Excel Inventory Import, Feishu Inventory Sheet Sync

**Inventory Balance Date（库存基准日）**:
The business date as of which current physical stock quantities are stated.
_Avoid_: Upload Time, File Modification Date

**Weekly Arrival（周度到港）**:
A positive tonnage expected at one Inventory Warehouse for one Product in one ISO Week. It becomes available for forecast fulfillment on that week's Sunday plus any explicitly saved per-row arrival delay days.
_Avoid_: Customs Completion, Actual Stock Movement

**Original Plan Baseline（原始计划基线）**:
The customer-plan quantity recorded at 100%. Amplification never changes this baseline; the retired reserve-percentage field is read only for history and is not a second demand multiplier.
_Avoid_: Default 120% Plan, Permanent Safety Plan

**Remaining Plan Tail（剩余计划尾段）**:
For one Customer, Product, and Inventory Warehouse, the future part of an Original Plan that remains after posted Orders take over through their latest shipment date. Only this tail can participate in a plan-amplification scenario.
_Avoid_: Whole Plan after an Order Exists, Order-duplicated Plan

**Shared Plan Amplification（共享计划放大）**:
A saved percentage for one Customer Plan, from 100.00% to 9999.99%, visible to every authorized colleague once explicitly pushed to everyone. It applies once to that plan's eligible Remaining Plan Tail in forecasts; extra tonnage equals `remaining × (percentage - 100%) / 100%`, without changing original plans, orders, or physical inventory.
_Avoid_: Personal Scenario, Inventory Reserve Setting, Customer-wide Multiplier

**Adjusted Remaining Plan（放大后剩余计划）**:
The Remaining Plan Tail plus the additional quantity from Shared Plan Amplification. It is a forecast requirement, not physical stock, a stock reservation, or a new order.
_Avoid_: Stock on Hand, Reserved Stock

**Formal Calculation Freshness（测算新鲜度）**:
The explicit indication that a derived calculation run uses current Shared Plan Amplification semantics and latest matrix inputs. Older runs remain historical and marked `待确认` (`stale`) until an authorized write or explicit recalculation creates a current result; reading must not repair them automatically.
_Avoid_: Silent Recalculation, Scenario Result as Formal Warning
