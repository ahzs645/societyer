# Sending payments from Societyer

For: the treasurer, and the developers building the feature.
Sources checked: 1 December 2026. Prices change, so check them again before you sign up for anything.

## 1. What Societyer does

Societyer gets payments ready for you. It does not send them. It never connects to your bank. You still log in to online banking and send the money yourself.

### The steps

1. **Pick what to pay.** You put items that are ready to pay into a *payment batch*:
   - bills that have been approved
   - expense claims that have been approved (paying people back)
   - payroll net pay (what each employee takes home)
2. **Approve the batch.** The batch follows your workspace's approval rules. If a rule needs two approvers, it waits for two. The person who made the batch can't approve it.
3. **Download a file.** Once the batch is approved, Societyer makes one of these:
   - a **CPA-005 file for Central 1 PaymentStream AFT** (see section 2)
   - a **simple CSV**, which you can check by eye or type into online banking by hand
   - a **bulk Interac e-Transfer CSV**, *only if* a documented format exists. None does yet (see section 2.6), so Societyer doesn't offer this.
4. **Upload it to your bank.** You upload the file in online banking. At Vancity that's PaymentStream AFT. Your bank may want its own approval before it sends anything (see section 4).
5. **Confirm it was sent.** Back in Societyer, you press **Confirm sent**. Each item is marked paid and recorded against a **Payments clearing** account:

   | Item | Debit | Credit |
   |---|---|---|
   | Bill | Accounts payable | Payments clearing |
   | Expense claim | Expense claims payable | Payments clearing |
   | Net pay | Net pay payable | Payments clearing |

6. **Match the bank withdrawal.** Your bank statement shows the whole batch as one withdrawal. When you match it, Societyer moves the total out of clearing: debit Payments clearing, credit the bank account. Once every batch is matched, clearing should be back at zero.

### Approving a claim during workspace setup

If you need to approve your own submitted claim while migrating records, open **Approvals → Approval rules**. An owner or admin with finance approval and management access can turn on **Allow owners and admins to approve their own claims during setup**. The setting starts off. If the workspace requires a second reviewer for policy changes, the 24 hours start when that reviewer accepts the request. You can end the window early from the same page.

Open the individual claim, review the amount and supporting records, and choose **Approve during setup**. Give a reason for the exception. The claim history records your name, role and reason. The activity log records the vote. The same process applies if you submitted or changed the claim for someone else.

Each vote counts once. Named approvers, required groups and additional votes still apply. Bulk approvals, bills and payment batches keep their normal rules. Claim approval leaves payment and journal posting for a separate step.

### Payee bank details

- A payee's institution number (3 digits), transit number (5 digits) and account number are stored encrypted in the workspace vault.
- Screens show them masked, for example `••••4321`.
- The bank file uses the encrypted details captured for review. Changes after submission require a new review.
- **The downloaded file has the full numbers in plain text.** Treat it like a cheque book. Upload it, then delete it from your computer and Downloads folder.

## 2. The CPA-005 format in brief

CPA-005 is Payments Canada's *Standard 005: Standards for the Exchange of Financial Data on AFT Files*. Canadian banks and credit unions use it for bulk direct deposits and pre-authorized debits. We checked the version on payments.ca. Its latest change took effect 23 November 2026.

Banks don't accept the standard exactly as written. Each publishes its own version with some changes. This section uses the standard, plus two versions people actually upload to:

- **Central 1**, which runs PaymentStream AFT for Vancity and other BC credit unions
- **RBC**

### 2.1 How a file is built

- Every record is **exactly 1464 characters**. The record types are A, C, D, E, F, I, J and Z (Standard 005, s. B.2).
- The file always goes in this order: **one A record** (header), then **C records** (payments), then **one Z record** (trailer). The A comes first and the Z comes last (s. B.4).
- RBC: a file may hold only C records between the header and trailer.
- Central 1: put a carriage return and line feed (CRLF) at the end of each record.
- The standard itself is written for bank-to-bank exchange. It uses the EBCDIC character set and has no line breaks. Files that customers upload are plain ASCII text instead. RBC lists ASCII values for its fill characters.
- **Numbers** go to the right and are filled with zeros on the left. **Text** is filled with spaces. A field you don't use is all zeros (number fields) or all spaces (text fields) (s. D.3).
- Each C record has room for **six payments** (six "segments"). Unused segments are all spaces. Once one segment is blank, every segment after it in that record must also be blank (s. D.1(c)).
- Every record carries a **record count**. The A record is `000000001`, and each record after it, including the Z, goes up by one.
- **Characters allowed at Central 1:** digits 0–9, letters a–z and A–Z, comma, dash, period and forward slash (plus spaces). Societyer should take accents and other symbols out of names before writing the file.

### 2.2 Header record (type A)

| Positions | Length | Kind | Field | What goes in it |
|---|---|---|---|---|
| 1 | 1 | text | Record type | `A` |
| 2–10 | 9 | number | Record count | `000000001` |
| 11–20 | 10 | text | Originator ID | The 10-digit ID your bank gives you (RBC calls it a client number) |
| 21–24 | 4 | number | File creation number | See section 2.5 |
| 25–30 | 6 | number | Creation date | `0YYDDD` (see below) |
| 31–35 | 5 | number | Destination data centre | Set by your bank. Central 1: `86900` (`86920` in Ontario). RBC Vancouver: `00300` |
| 36–55 | 20 | text | Reserved | Spaces |
| 56–58 | 3 | text | Currency | `CAD` or `USD` |
| 59–1464 | 1406 | text | Filler | Spaces |

**Dates are written as `0YYDDD`:** a zero, the last two digits of the year, then the day of the year. For example, 1 December 2026 is day 335, so it's `026335`. The standard says a bank may reject a file whose creation date is more than 7 days old. Central 1 also rejects one dated more than 7 days in the future.

### 2.3 Payment record (type C)

Positions 1–24 are shared by all six payments in the record:

| Positions | Length | Kind | Field |
|---|---|---|---|
| 1 | 1 | text | `C` |
| 2–10 | 9 | number | Record count |
| 11–24 | 14 | text | Origination control data: the originator ID plus the file creation number, the same as positions 11–24 of the header |

Then come six payment segments of 240 characters each. The first one is at positions 25–264. The full table below uses the first segment's positions. For segment *n*, add 240 × (*n* − 1).

| Positions | Length | Kind | Field | What Societyer writes |
|---|---|---|---|---|
| 25–27 | 3 | number | Transaction type | `200` for payroll, `452` for expense claims, `460` for bills (see 2.6) |
| 28–37 | 10 | number | Amount in cents | `0000012345` means $123.45. Must be more than zero |
| 38–43 | 6 | number | Date funds are available | `0YYDDD` |
| 44–52 | 9 | number | Payee's bank and branch | `0` + institution number (3 digits) + transit number (5 digits), for example `000101234` |
| 53–64 | 12 | text | Payee's account number | Digits only, starting from the left, spaces after (see 2.4) |
| 65–86 | 22 | number | Item trace number | Zeros. The bank fills it in |
| 87–89 | 3 | number | Stored transaction type | `000` |
| 90–104 | 15 | text | Your short name | Required |
| 105–134 | 30 | text | Payee's name | Required |
| 135–164 | 30 | text | Your full name | Required |
| 165–174 | 10 | text | Bank's user ID for you | Central 1: same as your originator ID. RBC: your client number |
| 175–193 | 19 | text | Your reference | Batch item reference, for example bill number |
| 194–202 | 9 | number | Bank and branch for returns | Central 1: your own branch, for example `080912310`. RBC: zeros |
| 203–214 | 12 | text | Account for returns | Central 1: your own account. RBC: spaces |
| 215–229 | 15 | text | Note for the payee | Optional. Some banks show it on the payee's statement |
| 230–251 | 22 | text | Filler | Spaces |
| 252–253 | 2 | text | Settlement code | Spaces |
| 254–264 | 11 | number | Invalid data element ID | Zeros. Must be zero when the file is first sent |

The six segments take up positions 25–1464.

### 2.4 Trailer record (type Z)

| Positions | Length | Kind | Field | Our value |
|---|---|---|---|---|
| 1 | 1 | text | `Z` | |
| 2–10 | 9 | number | Record count | Number of records in the file, counting the header and trailer |
| 11–24 | 14 | text | Origination control data | Same as positions 11–24 of the header |
| 25–38 | 14 | number | Total value of debits (D and J records) | Zeros |
| 39–46 | 8 | number | Number of debits | Zeros |
| 47–60 | 14 | number | Total value of credits (C and I records), in cents | Sum of all amounts |
| 61–68 | 8 | number | Number of credits | Number of payments |
| 69–82 | 14 | number | Total value of E corrections | Zeros |
| 83–90 | 8 | number | Number of E corrections | Zeros |
| 91–104 | 14 | number | Total value of F corrections | Zeros |
| 105–112 | 8 | number | Number of F corrections | Zeros |
| 113–1464 | 1352 | text | Filler | Spaces at Central 1. **RBC wants zeros from position 69 to 1464** |

If the totals or counts don't match the payment records, the whole file is rejected.

**Account numbers.** CPA-005 allows at most 12 characters. The standard says account numbers "need not be justified", but banks set their own rules:

- Central 1: "Omit embedded blanks and dashes. Left justified."
- RBC: "Enter all significant digits … Do not zero fill."
- The standard's own example shows the number pushed to the right with spaces in front.

Societyer writes digits only, starting from the left, with spaces after. That works for every version above.

The bank credits **the account number only**. The standard says the receiving bank "will rely solely on the account number for purposes of crediting the Payee's account". The payee's name is just for reference.

**Bank and branch number.** This is a 0, then the 3-digit institution number, then the 5-digit transit number. The standard requires it to appear on Payments Canada's Financial Institutions File, which isn't public. There is no check digit. Societyer can only check that the field is exactly 3 + 5 digits. It can warn about institution numbers it doesn't recognise, but it can't prove a branch exists.

### 2.5 File creation number

The file creation number is how the bank catches duplicate uploads.

- **Standard:** 4 digits. Goes up by one for each file. After 9999 it starts again at 0001. A repeated number is rejected. If a file is rejected, its number still counts as used.
- **Central 1:** starts at 0001 and must go up by exactly one each time. A repeated **or skipped** number is rejected. After testing you must reset to 0001. If you send several files in one day, each one needs its own number, in order.
- **RBC:** must be different from the last 9 numbers you sent. Test files use `TEST` as the number.

What this means for Societyer:

- Each originator ID keeps its own "next file number". The treasurer can edit it to match what the bank expects.
- When a batch's file is made again, it keeps the same number.
- The number only counts as used once the treasurer presses **Confirm sent**. Otherwise a file that was made but never uploaded would leave a gap, and Central 1 would reject the next file.

### 2.6 Transaction codes and other rules

The transaction codes come from Payments Canada **Standard 007**, Appendix I. The ones that matter for us:

| Code | Meaning |
|---|---|
| 200 | Payroll deposit (201–207 are special, vacation, overtime, advance, commission, bonus and adjustment payroll) |
| 450 | Miscellaneous payments |
| 452 | Expense payment |
| 460 | Accounts payable |
| 470 | Fees/dues |
| 480 | Donations |

Codes 300–329 are for the federal government only, and 600–620 for provincial and local governments only. Don't use them.

**How far back or forward you can date a payment**

| Source | Backdated | Future-dated |
|---|---|---|
| Standard 005 | No more than 30 days before the file's creation date | No limit set |
| Central 1 | No more than 30 days | No more than 45 days |
| RBC | No more than 30 days | No more than 173 days |

**Upload deadline at Central 1:** 2:00 pm Pacific, two business days before the payment date. You can go as late as 4:00 pm Pacific the business day before, but then Central 1 can't recall the payment if something is wrong.

**Bank-specific differences**

| | RBC | Central 1 (Vancity) |
|---|---|---|
| Destination data centre | One of its own centres (for example Vancouver `00300`) | `86900` |
| Currency | May be left blank (uses the default currency of your service) | `CAD` or `USD` |
| Invalid data element ID (end of each segment) | Spaces | Zeros |
| Trailer filler | Zeros | Spaces |
| Extra first line | A "routing record" when you send by Web File Transfer or FTP, for example `$$AA01CPA1464[PROD[NL$$` | None |

**The "80-byte" CPA-005 version.** This isn't a different layout. RBC's routing record has an option for "record broken down into 80 byte segments". That means the same 1464-character records are cut into 80-character lines. We couldn't confirm what `NL` means in RBC's routing record. We didn't find any other bank that publishes an 80-byte version.

**Bulk Interac e-Transfer.** No public, shared CSV format exists.

- Interac's own page only lists what the file needs: amount, recipient name, and an email, mobile number or account number. It says one file can hold up to 10,000 payments and each payment can be up to $25,000, depending on the bank. It does not list the columns.
- RBC uses an ISO 20022 file. Scotiabank says only "upload a file with the required information".
- Digital Commerce Bank publishes a CSV specification, but it only works at DC Bank. It is marked private and confidential, and every recipient has to be registered in DC Bank's system first.
- We found no Vancity page offering bulk e-Transfer sending for businesses.

So Societyer doesn't produce an Interac file. If you want, the simple CSV can serve as a checklist while you send e-Transfers one at a time.

### 2.7 Sources for sections 1–2

- Payments Canada, Standard 005 (revision effective 23 November 2026): https://www.payments.ca/sites/default/files/standard005eng.pdf
- Payments Canada, Standard 007, transaction codes: https://www.payments.ca/sites/default/files/standard007eng.pdf
- Central 1, *AFT File Specifications* (December 2022), copy hosted by Prospera Credit Union: https://www.prospera.ca/assets/pdf/CPA005%20AFT%20File%20Specifications.pdf. Vancity hosts the same file at https://www.vancity.com/viewport/mobile/SharedContent/documents/CPA005%20AFT%20File%20Specifications.pdf, but its site blocked our automated download.
- Central 1, *PaymentStream AFT Guide for File Upload* (July 2019): https://www.prospera.ca/assets/pdf/PaymentStream_AFT_Guide_File_Upload.pdf
- RBC, *CPA-005 Credit File Format Specifications* v10 (April 2021): https://www.rbcroyalbank.com/ach/file-451770.pdf
- Interac, bulk e-Transfer: https://www.interac.ca/en/how-to-use/interac-e-transfer/how-to-use-interac-e-transfer-bulk/
- RBC, Interac e-Transfer for Business: https://rbcroyalbank.com/business/paying-and-receiving/interac-etransfer-for-business.html
- Scotiabank, Interac e-Transfer Bulk Services: https://www.scotiabank.com/ca/en/small-business/business-banking/payments-and-merchant-services/bulk-e-interac.html
- DC Bank, *E-Transfer Bulk File Upload and File Formats* (2022): https://corporatesupport.dcbank.ca/hc/en-us/article_attachments/5967700251667

## 3. Other ways to send payments

Prices are as listed on each provider's site on 1 December 2026. "Not published" means we couldn't find the number.

| | Vancity PaymentStream AFT (file upload) | Plooto | Ramp (Canada) | Wagepoint |
|---|---|---|---|---|
| What it's for | Bulk direct deposits from your own Vancity account | Paying bills and getting paid | Cards, expenses, paying bills | Payroll only |
| Available in Canada | Yes. Vancity business members | Yes. Canadian company | Yes since July 2026. Quebec not eligible | Yes. Canadian small businesses only |
| Takes a CPA-005 file? | **Yes.** Central 1's version of CPA-005 | Not published | No. It pays bills you enter, upload as CSV, or sync from accounting software | No. It makes its own deposits |
| API Societyer could call | None published | No public API. Partner access through sales (third-party directories only) | Public developer API with Bills endpoints. Not confirmed whether it can create and pay Canadian bills | None mentioned |
| Monthly fee | Not published (see below) | Go $9. Grow from $32. Pro from $99. Currency not stated on the page | Free CA$0 per user. Plus CA$15 per user (billed yearly) + a platform fee (amount not published) | Lite $20 + $4 per person. Core $40 + $6. Plus $80 + $10 |
| Cost per payment | Not published (see below) | Domestic EFT or Interac: $1 on Go (Go allows at most 5 domestic payments a month), $0.50 on Grow and Pro | CAD EFT bill pay: "No additional fee". Takes 2–3 business days | Direct deposit included |
| Approvals | Can require a second user to approve each file. Users can't approve their own files | Go: one rule, one approver. Grow and Pro: custom rules | Rules by amount, role and vendor, all logged | Not checked |
| Fit for a small BC society | Good if you already bank at Vancity and pay enough people to cover setup | Good for low volume. Payments live in Plooto, not Societyer | Can work, but non-profit eligibility isn't stated, and it would duplicate Societyer's bills | Good for payroll if you also want it to send CRA payroll remittances. Doesn't pay bills |

**Vancity fees.** Vancity's AFT page says setup, release and transaction fees apply. Its site blocked our automated reads, so we couldn't see the amounts. A search excerpt of the Business Service Charge Bulletin (effective 31 August 2026) shows a PaymentStream AFT hard token at $20. A soft token on a phone is free.

For a sense of scale, FirstOntario Credit Union uses the same PaymentStream system and publishes these fees:

| FirstOntario fee | Amount |
|---|---|
| Setup | $150 |
| Each file upload | $10 |
| Each payment | $0.25 |

Those are **not** Vancity's fees. Ask Vancity Cash Management (CashManagement@vancity.com) for the EFT Service Request and Fee Schedule.

Things to know about Vancity:

- File upload and data entry are separate services. Switching between them means opening a new originator ID.
- Approval is set per user. One approval covers a whole file.
- Approval becomes mandatory once your monthly limit goes over $1 million.

### Sources for section 3

- Vancity, PaymentStream AFT: https://www.vancity.com/business/cash-management/automated-funds-transfer (blocked automated reads. Details from search excerpts)
- Vancity, PaymentStream AFT Q&A: https://cdn.vancity.com/v1/media/edge/images/vancouverci5821-vancity9f0e-prod943f-e9a1/media/Project/public-sites/www/Business/Cash-Management/Automated-Funds-Transfer/PaymentStream_AFT_QA.pdf
- Vancity, Business Service Charge Bulletin: https://www.vancity.com/Legal/Business/ServiceChargeBulletin/BusinessServiceChargeBulletin.pdf (blocked automated reads)
- FirstOntario, PaymentStream fees: https://www.firstontario.com/business/services/payment-stream/
- Plooto pricing: https://www.plooto.com/pricing
- Plooto API, third-party directory: https://apis.io/providers/plooto/
- Ramp Canada pricing: https://ramp.com/en-ca/pricing
- Ramp, Bill Pay for Canadian businesses: https://support.ramp.com/bill-pay-for-canadian-businesses
- Ramp developer API: https://docs.ramp.com/developer-api/v1/overview/introduction
- Wagepoint pricing: https://wagepoint.com/pricing

## 4. Recommendation and risks

### Recommendation

- **Use the PaymentStream AFT upload profile.** Societyer produces this Central 1 variant. Bank-specific formats such as RBC have different requirements. Your bank’s own upload and approval controls stay in place.
- **If you bank at Vancity:** ask for PaymentStream AFT File Upload. Turn on approval so a second person approves each file. That gives you two checks: the batch approval in Societyer, then the file approval at Vancity.
- **If you only pay a few people a month:** setup and per-file fees may not be worth it. Plain Interac e-Transfers or Plooto Go may cost less. You can still use the simple CSV as your checklist.
- **For payroll:** use Wagepoint if you want it to send CRA payroll remittances. Otherwise send net pay in the CPA-005 file with code 200.
- **Later:** Ramp's public API is the most likely thing Societyer could connect to. We'd need to confirm first that Canadian bill pay works through the API.

### Risks and how we handle them

| Risk | What Societyer does | Your control |
|---|---|---|
| **Wrong account number.** The bank deposits by account number only and doesn't check the name. | Bank details are encrypted and masked. Changing them is recorded in the audit history. Format checks: 3-digit institution, 5-digit transit, account up to 12 digits | Confirm new or changed bank details with the payee by phone, not by email. Send a small test payment before the first real one |
| **Same file uploaded twice** | A batch can be sent only once. The file creation number counts as used only after you press Confirm sent. Making the file again keeps the same number, so the bank rejects a second upload | Before uploading, check the file number and total against the bank's confirmation screen |
| **Payment comes back (closed account, wrong number)** | Not automatic. You record the return, which reopens the item and reverses the clearing entry | Watch for returned deposits on the bank statement. They come back to the account for returns |
| **File contents get out** | The file has unmasked account numbers | Delete the file after uploading. Don't email it |
| **Late upload** | The payment date is shown in plain dates. The file uses `0YYDDD` | At Central 1, upload by 2:00 pm Pacific two business days before payday |
| **One person controls everything** | Two approvers when the rule requires it. The person who made the batch can't approve it | Turn on second-user approval in your online banking too |
