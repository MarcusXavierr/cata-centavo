/**
 * One node of Pluggy's category tree: its id, its parent and its two labels.
 * `parentDescription` is carried only to match the wire shape and is never
 * read; `parentId` is the authoritative relationship.
 */
export type TaxonomyEntry = {
  readonly id: string;
  readonly parentId: string | null;
  readonly parentDescription?: string | null;
  readonly en: string;
  readonly pt: string;
};

/**
 * Pluggy's category tree, as returned by `GET /categories` on 2026-07-26 and
 * recorded in `docs/research/2026-07-26-phase-0-5-recon.md`.
 *
 * It ships as code rather than as a `cache.db` seed because `GET /categories`
 * is exposed to the same plan change as the transaction enrichment, and a
 * roll-up that stops working is an aggregate that stops working (design D3).
 *
 * Every entry carries Pluggy's `description` as `en` and its
 * `descriptionTranslated` as `pt`, copied verbatim from that recon table. The
 * 22 top-level labels match `category.ts`, and a test keeps the two in step.
 *
 * `02030001`, `02030002` and `02030003` carry `parentId: "02000000"` while
 * their ids and their `parentDescription` both point at `02030000`. Pluggy
 * contradicts itself there; `parentId` is what we build from.
 *
 * `as const satisfies` keeps every id as a literal, so `TaxonomyId` below is
 * the union of the 130 ids and a subcategory written into `mcc.ts` is
 * typo-checked at compile time.
 */
export const TAXONOMY = [

  { id: "01000000", parentId: null, en: "Income", pt: "Renda" },
  { id: "01010000", parentId: "01000000", en: "Salary", pt: "Salário" },
  { id: "01020000", parentId: "01000000", en: "Retirement", pt: "Aposentadoria" },
  { id: "01030000", parentId: "01000000", en: "Entrepreneurial activities", pt: "Atividades de empreendedorismo" },
  { id: "01040000", parentId: "01000000", en: "Government aid", pt: "Auxílio do governo" },
  { id: "01050000", parentId: "01000000", en: "Non-recurring income", pt: "Renda não-recorrente" },
  { id: "02000000", parentId: null, en: "Loans and financing", pt: "Empréstimos e financiamento" },
  { id: "02010000", parentId: "02000000", en: "Late payment and overdraft costs", pt: "Atraso no pagamento e custos de cheque especial" },
  { id: "02020000", parentId: "02000000", en: "Interests charged", pt: "Juros cobrados" },
  { id: "02030000", parentId: "02000000", en: "Financing", pt: "Financiamento" },
  { id: "02030001", parentId: "02000000", en: "Real estate financing", pt: "Financiamento imobiliário" },
  { id: "02030002", parentId: "02000000", en: "Vehicle financing", pt: "Financiamento de veículos" },
  { id: "02030003", parentId: "02000000", en: "Student loan", pt: "Empréstimo estudantil" },
  { id: "02040000", parentId: "02000000", en: "Loans", pt: "Empréstimos" },
  { id: "03000000", parentId: null, en: "Investments", pt: "Investimentos" },
  { id: "03010000", parentId: "03000000", en: "Automatic investment", pt: "Investimento automático" },
  { id: "03020000", parentId: "03000000", en: "Fixed income", pt: "Renda fixa" },
  { id: "03030000", parentId: "03000000", en: "Mutual funds", pt: "Fundos multimercado" },
  { id: "03040000", parentId: "03000000", en: "Variable income", pt: "Renda variável" },
  { id: "03050000", parentId: "03000000", en: "Margin", pt: "Ajuste de margem" },
  { id: "03060000", parentId: "03000000", en: "Proceeds interests and dividends", pt: "Juros de rendimentos de dividendos" },
  { id: "03070000", parentId: "03000000", en: "Pension", pt: "Pensão" },
  { id: "04000000", parentId: null, en: "Same person transfer", pt: "Transferência mesma titularidade" },
  { id: "04010000", parentId: "04000000", en: "Same person transfer - CASH", pt: "Transferência mesma titularidade - Dinheiro" },
  { id: "04020000", parentId: "04000000", en: "Same person transfer - PIX", pt: "Transferência mesma titularidade - PIX" },
  { id: "04030000", parentId: "04000000", en: "Same person transfer - TED", pt: "Transferência mesma titularidade - TED" },
  { id: "05000000", parentId: null, en: "Transfers", pt: "Transferências" },
  { id: "05010000", parentId: "05000000", en: "Transfer - Bank Slip", pt: "Transferência - Boleto bancário" },
  { id: "05020000", parentId: "05000000", en: "Transfer - Cash", pt: "Transferência - Dinheiro" },
  { id: "05030000", parentId: "05000000", en: "Transfer - Check", pt: "Transferência - Cheque" },
  { id: "05040000", parentId: "05000000", en: "Transfer - DOC", pt: "Transferências - DOC" }, // Pluggy serves "Transferências- DOC"; the space is restored here.
  { id: "05050000", parentId: "05000000", en: "Transfer - Foreign Exchange", pt: "Transferência - Câmbio" },
  { id: "05060000", parentId: "05000000", en: "Transfer - Internal", pt: "Transferência - Mesma instituição" },
  { id: "05070000", parentId: "05000000", en: "Transfer - PIX", pt: "Transferência - PIX" },
  { id: "05080000", parentId: "05000000", en: "Transfer - TED", pt: "Transferência - TED" },
  { id: "05090000", parentId: "05000000", en: "Third party transfers", pt: "Transferências para terceiros" },
  { id: "05090001", parentId: "05090000", en: "Third party transfer - Bank Slip", pt: "Transferência para terceiros - Boleto bancário" },
  { id: "05090002", parentId: "05090000", en: "Third party transfer - Debit Card", pt: "Transferência para terceiros - Débito" },
  { id: "05090003", parentId: "05090000", en: "Third party transfer - DOC", pt: "Transferência para terceiros - DOC" },
  { id: "05090004", parentId: "05090000", en: "Third party transfer - PIX", pt: "Transferência para terceiros - PIX" },
  { id: "05090005", parentId: "05090000", en: "Third party transfer - TED", pt: "Transferência para terceiros - TED" },
  { id: "05100000", parentId: "05000000", en: "Credit card payment", pt: "Pagamento de cartão de crédito" },
  { id: "06000000", parentId: null, en: "Legal obligations", pt: "Obrigações legais" },
  { id: "06010000", parentId: "06000000", en: "Blocked balances", pt: "Saldo bloqueado" },
  { id: "06020000", parentId: "06000000", en: "Alimony", pt: "Pensão alimentícia" },
  { id: "07000000", parentId: null, en: "Services", pt: "Serviços" },
  { id: "07010000", parentId: "07000000", en: "Telecommunications", pt: "Telecomunicação" },
  { id: "07010001", parentId: "07010000", en: "Internet", pt: "Internet" },
  { id: "07010002", parentId: "07010000", en: "Mobile", pt: "Celular" },
  { id: "07010003", parentId: "07010000", en: "TV", pt: "TV" },
  { id: "07020000", parentId: "07000000", en: "Education", pt: "Educação" },
  { id: "07020001", parentId: "07020000", en: "Online Courses", pt: "Cursos online" },
  { id: "07020002", parentId: "07020000", en: "University", pt: "Universidade" },
  { id: "07020003", parentId: "07020000", en: "School", pt: "Escola" },
  { id: "07020004", parentId: "07020000", en: "Kindergarten", pt: "Creche" },
  { id: "07030000", parentId: "07000000", en: "Wellness and fitness", pt: "Saúde e bem-estar" },
  { id: "07030001", parentId: "07030000", en: "Gyms and fitness centers", pt: "Academia e centros de lazer" },
  { id: "07030002", parentId: "07030000", en: "Sports practice", pt: "Prática de esportes" },
  { id: "07030003", parentId: "07030000", en: "Wellness", pt: "Bem-estar" },
  { id: "07040000", parentId: "07000000", en: "Tickets", pt: "Bilhetes" },
  { id: "07040001", parentId: "07040000", en: "Stadiums and arenas", pt: "Estádios e arenas" },
  { id: "07040002", parentId: "07040000", en: "Landmarks and museums", pt: "Museus e pontos turísticos" },
  { id: "07040003", parentId: "07040000", en: "Cinema, theater and concerts", pt: "Cinema, Teatro e Concertos" },
  { id: "08000000", parentId: null, en: "Shopping", pt: "Compras" },
  { id: "08010000", parentId: "08000000", en: "Online shopping", pt: "Compras online" },
  { id: "08020000", parentId: "08000000", en: "Electronics", pt: "Eletrônicos" },
  { id: "08030000", parentId: "08000000", en: "Pet supplies and vet", pt: "Pet Shops e veterinários" },
  { id: "08040000", parentId: "08000000", en: "Clothing", pt: "Vestiário" },
  { id: "08050000", parentId: "08000000", en: "Kids and toys", pt: "Artigos infantis" },
  { id: "08060000", parentId: "08000000", en: "Bookstore", pt: "Livraria" },
  { id: "08070000", parentId: "08000000", en: "Sports goods", pt: "Artigos esportivos" },
  { id: "08080000", parentId: "08000000", en: "Office supplies", pt: "Papelaria" },
  { id: "08090000", parentId: "08000000", en: "Cashback", pt: "Cashback" },
  { id: "09000000", parentId: null, en: "Digital services", pt: "Serviços digitais" },
  { id: "09010000", parentId: "09000000", en: "Gaming", pt: "Jogos e videogames" },
  { id: "09020000", parentId: "09000000", en: "Video streaming", pt: "Streaming de vídeo" },
  { id: "09030000", parentId: "09000000", en: "Music streaming", pt: "Streaming de música" },
  { id: "10000000", parentId: null, en: "Groceries", pt: "Supermercado" },
  { id: "11000000", parentId: null, en: "Food and drinks", pt: "Alimentos e bebidas" },
  { id: "11010000", parentId: "11000000", en: "Eating out", pt: "Restaurantes, bares e lanchonetes" },
  { id: "11020000", parentId: "11000000", en: "Food delivery", pt: "Delivery de alimentos" },
  { id: "12000000", parentId: null, en: "Travel", pt: "Viagens" },
  { id: "12010000", parentId: "12000000", en: "Airport and airlines", pt: "Aeroportos e cias. aéreas" },
  { id: "12020000", parentId: "12000000", en: "Accomodation", pt: "Hospedagem" },
  { id: "12030000", parentId: "12000000", en: "Mileage programs", pt: "Programas de milhagem" },
  { id: "12040000", parentId: "12000000", en: "Bus tickets", pt: "Passagem de ônibus" },
  { id: "13000000", parentId: null, en: "Donations", pt: "Doações" },
  { id: "14000000", parentId: null, en: "Gambling", pt: "Apostas" },
  { id: "14010000", parentId: "14000000", en: "Lottery", pt: "Loteria" },
  { id: "14020000", parentId: "14000000", en: "Online bet", pt: "Apostas online" },
  { id: "15000000", parentId: null, en: "Taxes", pt: "Impostos" },
  { id: "15010000", parentId: "15000000", en: "Income taxes", pt: "Imposto de renda" },
  { id: "15020000", parentId: "15000000", en: "Taxes on investments", pt: "Imposto sobre investimentos" },
  { id: "15030000", parentId: "15000000", en: "Tax on financial operations", pt: "Impostos sobre operações financeiras" },
  { id: "16000000", parentId: null, en: "Bank fees", pt: "Taxas bancárias" },
  { id: "16010000", parentId: "16000000", en: "Account fees", pt: "Taxas de conta corrente" },
  { id: "16020000", parentId: "16000000", en: "Wire transfer fees and ATM fees", pt: "Taxas sobre transferências e caixa eletrônico" },
  { id: "16030000", parentId: "16000000", en: "Credit card fees", pt: "Taxas de cartão de crédito" },
  { id: "17000000", parentId: null, en: "Housing", pt: "Moradia" },
  { id: "17010000", parentId: "17000000", en: "Rent", pt: "Aluguel" },
  { id: "17020000", parentId: "17000000", en: "Utilities", pt: "Serviços de utilidade pública" },
  { id: "17020001", parentId: "17020000", en: "Water", pt: "Água" },
  { id: "17020002", parentId: "17020000", en: "Electricity", pt: "Eletricidade" },
  { id: "17020003", parentId: "17020000", en: "Gas", pt: "Gás" },
  { id: "17030000", parentId: "17000000", en: "Houseware", pt: "Utensílios para casa" },
  { id: "17040000", parentId: "17000000", en: "Urban land and building tax", pt: "Impostos sobre moradia" },
  { id: "18000000", parentId: null, en: "Healthcare", pt: "Saúde" },
  { id: "18010000", parentId: "18000000", en: "Dentist", pt: "Dentista" },
  { id: "18020000", parentId: "18000000", en: "Pharmacy", pt: "Farmácia" },
  { id: "18030000", parentId: "18000000", en: "Optometry", pt: "Ótica" },
  { id: "18040000", parentId: "18000000", en: "Hospital clinics and labs", pt: "Hospitais, clínicas e laboratórios" },
  { id: "19000000", parentId: null, en: "Transportation", pt: "Transporte" },
  { id: "19010000", parentId: "19000000", en: "Taxi and ride-hailing", pt: "Táxi e transporte privado urbano" },
  { id: "19020000", parentId: "19000000", en: "Public transportation", pt: "Transporte público" },
  { id: "19030000", parentId: "19000000", en: "Car rental", pt: "Aluguel de veículos" },
  { id: "19040000", parentId: "19000000", en: "Bicycle", pt: "Aluguel de bicicletas" },
  { id: "19050000", parentId: "19000000", en: "Automotive", pt: "Serviços automotivos" },
  { id: "19050001", parentId: "19050000", en: "Gas stations", pt: "Postos de gasolina" },
  { id: "19050002", parentId: "19050000", en: "Parking", pt: "Estacionamentos" },
  { id: "19050003", parentId: "19050000", en: "Tolls and in vehicle payment", pt: "Pedágios e pagamentos no veículo" },
  { id: "19050004", parentId: "19050000", en: "Vehicle ownership taxes and fees", pt: "Taxas e impostos sobre veículos" },
  { id: "19050005", parentId: "19050000", en: "Vehicle maintenance", pt: "Manutenção de veículos" },
  { id: "19050006", parentId: "19050000", en: "Traffic tickets", pt: "Multas de trânsito" },
  { id: "20000000", parentId: null, en: "Insurance", pt: "Seguros" },
  { id: "200100000", parentId: "20000000", en: "Life insurance", pt: "Seguro de vida" },
  { id: "200200000", parentId: "20000000", en: "Home insurance", pt: "Seguro residencial" },
  { id: "200300000", parentId: "20000000", en: "Health insurance", pt: "Seguro saúde" },
  { id: "200400000", parentId: "20000000", en: "Vehicle insurance", pt: "Seguro de veículos" },
  { id: "21000000", parentId: null, en: "Leisure", pt: "Lazer" },
  { id: "99999999", parentId: null, en: "Other", pt: "Outros" },
] as const satisfies readonly TaxonomyEntry[];

/** Any id in the tree: one of the 22 groups or anything below one. */
export type TaxonomyId = (typeof TAXONOMY)[number]["id"];
