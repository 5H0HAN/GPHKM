export type FulfillmentPartyDetailsRow = {
  customerName: string | null;
  customerEmail: string | null;
  commercialSource: string | null;
  sourceSupplierName: string | null;
  sourceSupplierContactName: string | null;
  sourceSupplierEmail: string | null;
};

export function projectFulfillmentPartyDetails(row: FulfillmentPartyDetailsRow) {
  const supplierSourced = row.commercialSource === "SUPPLIER_SOURCED";
  const sourceIsKnown = row.commercialSource === "PLATFORM_OWNED" || supplierSourced;

  return {
    customer: { name: row.customerName, email: row.customerEmail },
    source: {
      label: row.commercialSource === "PLATFORM_OWNED"
        ? "Platform Listed"
        : supplierSourced
          ? "Supplier Sourced"
          : "Source details unavailable",
      supplier: sourceIsKnown && supplierSourced ? {
        name: row.sourceSupplierName,
        contactName: row.sourceSupplierContactName,
        email: row.sourceSupplierEmail,
      } : null,
    },
  };
}
