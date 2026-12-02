# Set up payroll for live use

Open **Payroll → Payroll settings → Live payroll setup**. The direct route is `/app/payroll?setup=1`. A finance editor can save partial progress and return later. The payroll register and semester planner show the counts and review status. The planner receives a summary and keeps the evidence references in Payroll settings.

| Setup item | What to record | When the item is complete |
| --- | --- | --- |
| External payments and submissions | Who makes employee deposits, pays CRA remittances, submits CRA slips and submits Service Canada ROEs. Include the procedure or location of the receipt for each. | All four arrangements have a reference. The responsible person or service performs the payment or submission externally. |
| CRA calculator comparison | Use identical pay date, province, pay frequency, earnings, TD1 claims and year-to-date balances. Keep the Societyer rule edition, CRA inputs, both outputs and an explanation of each difference in the referenced record. | Record the actual date, evidence reference and a matched or reconciled result. An open difference stays visible. [CRA Payroll Deductions Online Calculator](https://www.canada.ca/en/revenue-agency/services/e-services/digital-services-businesses/payroll-deductions-online-calculator.html) |
| Canadian payroll professional sign-off | The reviewer’s name and designation, actual sign-off date, and reference to their signed review covering the applicable cases and rule edition. | All three fields are present. Retain the signed document in the organization’s controlled records. |

Setup records describe the organization’s arrangements. Each actual deposit or filing still goes through the bank, CRA, Service Canada or the contracted provider. The December 2 review found no recorded PDOC comparison or professional sign-off. The worked examples, screenshots and tests use synthetic records. [Full review and test evidence](audits/2026-12-02-payroll/README.md)

## Connect a licensed provider

The shared service starts with **Deel Global Payroll**. Its first operation lists payroll cycles for the legal entity assigned to the workspace. Optional dates filter the results, and **Next page** reads the following ten cycles. This lookup leaves payroll runs, deductions, bank payments and filings untouched. The native calculation and CSV import workflows can be used independently.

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

4. Reopen **Payroll settings → Licensed provider connection** in a hosted workspace. A finance reader can see whether the credentials are configured. A finance editor can choose **List payroll cycles**. A successful result, including an empty result for the selected dates, verifies access to that endpoint. A denial calls for checking the token, environment, entity and scope.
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

Exercise the vendor’s sample response, a second page, an empty response, incorrect credentials and a response outside the assigned account. The automated suite also installs a synthetic second provider with a different credential header, POST request and result mapper. Run `npm run test:payroll-setup` and `npm run test:responsive-payroll -- --grep 'live payroll setup|provider lookup controls'`.

CPTL publishes a licensed calculation offering and describes an authorized API key and Swagger contract. Payworks publishes its payroll API capabilities and account onboarding. PaymentEvolution offers developer access. These three services remain candidates for additional adapters. Each calculation, deposit or filing operation needs a domain-specific implementation for its results or side effects. [CPTL](https://metca.com/products/cptl/) · [Payworks payroll API](https://anypoint.mulesoft.com/exchange/portals/payworks-0/6f344111-e38f-41ec-a3b6-25455816329d/ca-pw-api-payroll-exp/) · [Payworks onboarding](https://anypoint.mulesoft.com/exchange/portals/payworks-0/pages/Getting%20started/) · [PaymentEvolution](https://paymentevolution.com/products/developers)
