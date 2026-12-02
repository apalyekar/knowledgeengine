# Sample documents for trying the app

Made up documents, one of each knowledge type, each with a version 1 and a version 2 that has noticeable changes. All figures, names and timeframes are made up.

| File | Mostly becomes | Main changes in version 2 |
|---|---|---|
| `mail-order-pharmacy.md` | Articles | Supply 90 days to 100 days; Tier 1 copay $0 to $2; Tier 2 copay $10 to $15; delivery 5 to 7 days to 3 to 5 days; new section on temperature sensitive drugs; new review date |
| `prior-authorization-request.md` | Guided task | New step to check for a preferred alternative; form now sent electronically; decision time 72 hours to 48 hours; escalation now goes to the clinical pharmacist line; fax number added to "have ready" |
| `mail-order-scripts.md` | Verbatim scripts | Greeting reworded; disclaimer reworded and extended; new cold shipping notice script; closing unchanged |

## Formats

Each document comes as Markdown (`v1/`, `v2/`) and as PDF (`pdf/v1/`, `pdf/v2/`). The PDFs print section headings in capitals, which is how the app recognises sections in a PDF. Use one format per document: a PDF and a Markdown file with the same name count as the same document.

## How to use them

1. Sign in as Priya (Knowledge author) and open **Upload documents**.
2. Upload the three files from `v1/`. Watch each step, then open **Documents** to see the pieces made from each file.
3. Take the pieces through **Approvals** (Marcus as reviewer; Dana as Legal for the scripts) until they are published.
4. Ask questions in **Advocate** or **Member chat**, for example "How long does mail order take?" or "How do I request a prior authorization?".
5. Upload the file with the **same name** from `v2/`. The app treats it as a new version of the same document: affected pieces are flagged as being updated, keep serving their approved version, and updated drafts are proposed. See **Document changes**.
6. Approve and publish the updates, then ask the same questions again to see the new answers.

The file name is what links version 1 and version 2, so keep it unchanged when you edit a document.

## What a new workspace already has

So that every screen has something to look at, a new workspace starts with a little sample activity (made with `scripts/add-sample-activity.ts`): a Pharmacy services guide with a piece that duplicates the refill article (see Needs your attention and Review merge), a Plan letters document whose newer version is already compared (see Document changes), a saved newer version of the Member services help topics to preview and compare yourself, pieces waiting in Approvals for Marcus, Dana and Lena, a few pieces with earlier versions in History, links between documents in the Knowledge Graph, and three unanswered questions. The files in this folder are separate: they cover mail order and prior authorization, which the starting content leaves out.
