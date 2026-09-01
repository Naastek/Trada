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
The validated, non-writing interpretation of one workbook under one Inventory Import Template and Inventory Balance Date. Confirmation is allowed only while the file, template, and date still match that preview.
_Avoid_: Dry Run Result detached from its inputs
