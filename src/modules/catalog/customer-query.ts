export const CUSTOMER_CATALOG_PAGE_SIZES = [20, 50, 100] as const;
export const DEFAULT_CUSTOMER_CATALOG_PAGE_SIZE = 20;
export const CUSTOMER_CATALOG_SORTS = [
  "price-asc", "price-desc", "title-asc", "title-desc",
  "language-asc", "language-desc", "link-type-asc", "link-type-desc", "turnaround-asc", "turnaround-desc",
] as const;
export const DEFAULT_CUSTOMER_CATALOG_SORT = "price-asc";
export const CUSTOMER_CATALOG_LAYOUTS = ["rows", "cards"] as const;

export type CustomerCatalogSort = typeof CUSTOMER_CATALOG_SORTS[number];
export type CustomerCatalogLayout = typeof CUSTOMER_CATALOG_LAYOUTS[number];

export function customerCatalogPageSize(value: unknown): typeof CUSTOMER_CATALOG_PAGE_SIZES[number] {
  const parsed = typeof value === "string" && /^\d{1,3}$/.test(value) ? Number(value) : value;
  return CUSTOMER_CATALOG_PAGE_SIZES.includes(parsed as typeof CUSTOMER_CATALOG_PAGE_SIZES[number])
    ? parsed as typeof CUSTOMER_CATALOG_PAGE_SIZES[number]
    : DEFAULT_CUSTOMER_CATALOG_PAGE_SIZE;
}

export function customerCatalogLookupPageSize(listingCount: number): number {
  return Number.isSafeInteger(listingCount) && listingCount > 0 ? Math.min(25, listingCount) : 1;
}

export function customerCatalogSort(value: unknown): CustomerCatalogSort {
  return typeof value === "string" && CUSTOMER_CATALOG_SORTS.includes(value as CustomerCatalogSort)
    ? value as CustomerCatalogSort
    : DEFAULT_CUSTOMER_CATALOG_SORT;
}

export function customerCatalogLayout(value: unknown): CustomerCatalogLayout {
  return value === "cards" ? "cards" : "rows";
}

export function customerCatalogPagination(requestedPage: unknown, total: number, requestedPageSize: unknown) {
  const pageSize = customerCatalogPageSize(requestedPageSize);
  const pageCount = Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
  const parsedPage = typeof requestedPage === "string" && /^[1-9]\d{0,4}$/.test(requestedPage)
    ? Number(requestedPage)
    : requestedPage;
  const page = typeof parsedPage === "number" && Number.isSafeInteger(parsedPage) && parsedPage > 0
    ? Math.min(parsedPage, pageCount)
    : 1;
  return { page, pageCount, total: Math.max(0, total), pageSize, offset: (page - 1) * pageSize };
}
