/**
 * A full, synthetic `GET /identity` body: every personal field Pluggy can send,
 * so a test can prove none of it but the CPF gets past the adapter. All values
 * are invented; the CPF is the synthetic owner used across the suite.
 */
export const OWNER_CPF = "12345678909";

export const IDENTITY_SECRETS = {
  fullName: "Beltrana Sintetica de Teste",
  email: "beltrana.sintetica@example.test",
  phone: "11987650000",
  street: "Rua Imaginaria das Flores",
  birthDate: "1977-03-21",
  accountNumber: "0098765",
  paycheckAccount: "7654321",
} as const;

export function identityBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "identity-1",
    itemId: "conn-1",
    fullName: IDENTITY_SECRETS.fullName,
    companyName: null,
    document: "123.456.789-09",
    documentType: "CPF",
    taxNumber: "123.456.789-09",
    jobTitle: "Analista",
    birthDate: `${IDENTITY_SECRETS.birthDate}T00:00:00.000Z`,
    investorProfile: "Moderate",
    establishmentCode: null,
    establishmentName: null,
    emails: [{ value: IDENTITY_SECRETS.email, type: "Personal" }],
    phoneNumbers: [{ value: IDENTITY_SECRETS.phone, type: "Personal" }],
    addresses: [
      {
        fullAddress: `${IDENTITY_SECRETS.street}, 42`,
        primaryAddress: IDENTITY_SECRETS.street,
        city: "Cidade Ficticia",
        postalCode: "00000-000",
        state: "SP",
        country: "Brasil",
        type: "Personal",
      },
    ],
    relations: [{ type: "Mother", name: "Fulana Sintetica Mae", document: null }],
    qualifications: { companyCnpj: null, occupation: "Analista", informedIncome: { amount: 1000 } },
    financialRelationships: {
      startDate: "2010-01-01T00:00:00.000Z",
      productsServicesType: ["CONTA_DEPOSITO_A_VISTA"],
      accounts: [{ compeCode: "260", branchCode: "0001", number: IDENTITY_SECRETS.accountNumber, checkDigit: "1", type: "CONTA_DEPOSITO_A_VISTA" }],
      paychecksBankLink: [{ employerName: "Empregadora Sintetica", accountNumber: IDENTITY_SECRETS.paycheckAccount }],
    },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}
