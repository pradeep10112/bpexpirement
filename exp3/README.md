# Exp 3 - Update / Alter / Components / Delete (Express backend)

    cd exp3
    npm install
    npm start          # http://localhost:3001

**Exp 2** is a single HTML file (`exp2/EXP-2.html`) with no server of its own, plus ONE data file, `exp2/customers.json`.
**Exp 3** is the only Express backend. It reads/writes `customers.json`, and also serves Exp 2's page at
`http://localhost:3001/exp2/EXP-2.html` (or double-click EXP-2.html; it talks to Exp 3 on localhost:3001).
So a change made in Exp 3 appears in Exp 2 after a reload.

**Exp 2 without any server (Chrome / Edge):** open `exp2/EXP-2.html`, click **Open customers.json** in the banner and pick
`exp2/customers.json`. Exp 2 then reads and saves that file directly. After a restart of the browser use **Reconnect**.
Update / Alter / Components / Delete still need Exp 3.

**Exp 4** is a separate page for altering existing designs and counting designs per customer. Start Exp 3, then open
`http://localhost:3001/exp4/EXP-4.html` or use the **Exp 4** link in the Exp 2 / Exp 3 navigation. Changes are saved
to the same `exp2/customers.json` file through Exp 3's API.
Exp 2, Exp 3, and Exp 4 link to one another; when Exp 2 is opened directly as a file, its Exp 3 / Exp 4 links use the default server address `http://localhost:3001`.

## Where the data lives
- **Exp 2's JSON file** is the only customer store. `config.json` -> `exp2DataPath` points to it
  (default `../exp2/customers.json`). To use another location, paste the "Copy as path" of the
  file there (quotes are fine, e.g. `"C:\\Users\\you\\...\\exp2\\data\\history.json"`), or set the
  `EXP2_DATA_PATH` environment variable. Every change made in Exp 3 is written straight into that file,
  so Exp 2 shows it.
- **`exp3/data/alter.json`** - log of every Update / Alter / component change (what changed, from -> to).
- **Delete** removes the record from the Exp 2 file and every `alter.json` entry for it. Deleting a
  customer's last record leaves nothing of that customer in either file.

## Features (History page)
| Button | What it does | API |
|---|---|---|
| Update | change phone, email, racks (cupboards), shelves | `PATCH /api/customers/:id` |
| Alter | reload the design in Create: change customer/rack details, room, door style, components; Accept saves the altered values to the same record | `PUT /api/customers/:id` |
| Components | add / remove extra components (glass doors, lamp, ladder, lock, drawer unit, custom...) for a customer | `POST /api/customers/:id/components`, `DELETE .../components/:cid` |
| New design | new record for an existing customer | `POST /api/customers` |
| Delete / Delete customer | remove one record / all of a customer's records | `DELETE /api/customers/:id` (record id or `CUST-0001`) |

Other: `GET /api/customers`, `GET /api/customers/:id`, `GET /api/alterations`, `GET /api/config`.

Rules enforced on the server: phone 7-15 digits and unique per customer, valid email, racks/shelves whole
numbers within what the room can hold (shelves >= 200 mm pitch, 3 wall runs), components 1-999 each.
A phone/email change applies to all of that customer's designs so the customer ID stays consistent.
