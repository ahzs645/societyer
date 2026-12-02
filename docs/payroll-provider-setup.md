# Manual payroll records and optional provider setup

## Start with the payroll register

Open **Payroll → New pay run**, or choose **Enter pay run manually** in an empty register. Enter the pay period, pay date, gross pay, deductions and net pay from your records. You can save totals for the whole run or enter amounts by employee. Open the saved run to review or edit it. After paying employees, you can add the deposit batch or receipt reference to **Notes**. Finance editors can do this in a new workspace without opening Payroll settings, connecting a provider or recording a review.

Use **Year-end slips → New slip** or **Records of employment → New record of employment** to keep draft records. You can enter the person’s name directly. After you file externally, update the record with the filing date and confirmation number for a slip, or the issue date and serial number for an ROE.

After paying a CRA remittance externally, open the corresponding row in **Payroll → Remittances**. Record the amount, actual payment date and confirmation or reviewed payment notes. If the workspace has no saved CRA payroll account, enter the RP account from the receipt on that remittance. The register keeps it with the payment. Employee deposits, remittance payments and agency submissions take place through the bank, agency or contracted provider.

## Record an arrangement or review when it applies

Open **Payroll → Payroll settings → Optional arrangements and reviews** at `/app/payroll?setup=1`. You can leave every field blank, save a single reference or return to a partial entry. A saved open PDOC difference appears in the register and semester planner. You can continue entering payroll while it is open. The planner displays summaries and keeps the underlying evidence references in Payroll settings.

| Optional record | What to record | How it appears |
| --- | --- | --- |
| External payments and submissions | Who makes a deposit, pays a CRA remittance, submits CRA slips or submits a Service Canada ROE, and where to find the procedure or receipt. | Each saved arrangement counts independently. |
| CRA calculator comparison | Use identical pay date, province, pay frequency, earnings, TD1 claims and year-to-date balances. Keep the Societyer rule edition, CRA inputs, both outputs and an explanation of each difference in the referenced record. | A date, evidence reference and matched or reconciled result mark the comparison as recorded. You can also record an open difference. [CRA Payroll Deductions Online Calculator](https://www.canada.ca/en/revenue-agency/services/e-services/digital-services-businesses/payroll-deductions-online-calculator.html) |
| Canadian payroll professional sign-off | The reviewer’s name and designation, actual sign-off date, and reference to the signed review of the applicable cases and rule edition. | The signed review is marked as recorded once all three fields are present. Retain the signed document in the organization’s controlled records. |

The December 2 audit exercised the provider service with synthetic credentials and responses. A licensed workspace connection, an actual CRA Payroll Deductions Online Calculator (PDOC) comparison and a Canadian payroll professional’s sign-off are still unverified. All three are optional for manual recordkeeping. [Full review and test evidence](audits/2026-12-02-payroll/README.md)

## Connect a licensed provider

Connect a provider only if you want vendor lookups. The shared service starts with **Deel Global Payroll**. Its first operation lists payroll cycles for the legal entity assigned to the workspace. Optional dates filter the results, and **Next page** reads up to ten more cycles. Manual entry, native calculation and CSV import are available independently.

1. Obtain the legal entity UUID and a bearer token authorized for `legal-entity:read` for the appropriate Deel environment. Begin with Deel’s demo environment if your account has access. [Deel payroll cycles](https://developer.deel.com/api/reference/endpoints/list-cycles/get-legal-entities-by-legal-entity-id-payroll-events-v-2026-01-01) · [Deel authentication](https://developer.deel.com/api/authentication)
2. In the **Convex deployment serving the workspace**, store the token as a private environment variable, for example `SOCIETYER_PAYROLL_SECRET_EXAMPLE_DEEL`. Generate separate names for different workspace credentials. A browser environment variable would expose the token.
3. Set `SOCIETYER_PAYROLL_PROVIDER_BINDINGS_JSON` on that deployment. Use the actual Societyer society ID as the outer key. Replace the example UUID with the approved Deel legal entity. The binding contains only a reference to the token.

```json
{
  "<society-id>": {
    "deel": {
      "environment": "sandbox",
      "account": { "legalEntity": "00000000-0000-4000-8000-000000000001" },
      "credentials": { "token": "SOCIETYER_PAYROLL_SECRET_EXAMPLE_DEEL" }
    }
  }
}
```

4. Expand **Payroll settings → Licensed provider connection (optional)** in a hosted workspace. A finance reader can see whether the credentials are configured. A finance editor can choose **List payroll cycles**. A successful result, including an empty result for the selected dates, verifies access to that endpoint. A denial calls for checking the token, environment, entity and scope.
5. For a licensed production account, assign its production credential and entity and change the binding environment to `production`. Run the read-only lookup again. To disconnect, remove that provider’s entry for the workspace and revoke the credential at the provider when appropriate.

The operator may assign multiple providers to one workspace. The provider name saved beside a clearing account is a bookkeeping label. API access comes from the deployment binding. Local and demo workspaces can retain setup records and import provider CSVs. Live lookups run on the hosted backend.

## Define another provider

Add a TypeScript definition under `convex/providers/payroll/` and register it in the `payrollProviders` array. The settings drawer discovers its labeled operations and fields from the catalog. The server resolves the current workspace’s authorised account, retrieves credentials, applies the shared transport and maps the response before sending rows to the browser. [Definition interface](../convex/providers/payroll/definition.ts) · [Deel implementation](../convex/providers/payroll/deel.ts) · [Shared service](../convex/providers/payroll/service.ts)

| Part of the definition | What the adapter supplies |
| --- | --- |
| Identity and documentation | A stable key, display name and official contract URL. |
| Environment and account | Fixed HTTPS origins for sandbox and production, plus validation of the operator-assigned account identifiers. |
| Authentication | The required credential names and a function that builds the vendor’s headers. This function receives the account and environment and can asynchronously obtain a short-lived token from the vendor’s documented authentication endpoint. The deployment resolves secret references with the `SOCIETYER_PAYROLL_SECRET_` prefix. |
| Operations | A key, button label, declared text or date inputs and a request builder. It receives the approved account, validated inputs and optional opaque cursor, and returns a path, method and optional JSON body for a documented lookup. |
| Response mapping | Validate the provider response and account attribution. Return display rows and an optional next-page cursor. Omit raw payloads, employee details and credentials. |

Exercise the vendor’s sample response, a second page, an empty response, incorrect credentials and a response outside the assigned account. The automated suite also installs a synthetic second provider with a different credential header, POST request and result mapper. Run `npm run test:payroll-setup` and `npm run test:responsive-payroll -- --grep 'manual payroll records|live payroll setup|provider lookup controls'`.

CPTL publishes a licensed calculation offering and describes an authorized API key and Swagger contract. Payworks publishes its payroll API capabilities and account onboarding. PaymentEvolution offers developer access. These three services remain candidates for additional adapters. Each calculation, deposit or filing operation needs a domain-specific implementation for its results or side effects. [CPTL](https://metca.com/products/cptl/) · [Payworks payroll API](https://anypoint.mulesoft.com/exchange/portals/payworks-0/6f344111-e38f-41ec-a3b6-25455816329d/ca-pw-api-payroll-exp/) · [Payworks onboarding](https://anypoint.mulesoft.com/exchange/portals/payworks-0/pages/Getting%20started/) · [PaymentEvolution](https://paymentevolution.com/products/developers)
