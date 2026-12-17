import "server-only";

import { db } from "@/lib/db";

export const CUSTOMER_DIRECTORY_PAGE_SIZE = 25;

export async function listBookingCustomers(input: {
  search?: string;
  page: number;
}) {
  const search = input.search?.trim();
  const where = search
    ? {
        OR: [
          { name: { contains: search, mode: "insensitive" as const } },
          { taxId: { contains: search.toUpperCase() } },
          { email: { contains: search, mode: "insensitive" as const } },
        ],
      }
    : {};

  const [customers, total] = await Promise.all([
    db.customer.findMany({
      where,
      orderBy: [{ name: "asc" }, { id: "asc" }],
      skip: (input.page - 1) * CUSTOMER_DIRECTORY_PAGE_SIZE,
      take: CUSTOMER_DIRECTORY_PAGE_SIZE,
      select: {
        id: true,
        name: true,
        taxId: true,
        email: true,
        _count: { select: { bookingRequests: true } },
        bookingRequests: {
          orderBy: [{ startDate: "desc" }, { id: "desc" }],
          take: 1,
          select: { id: true, startDate: true, endDate: true },
        },
      },
    }),
    db.customer.count({ where }),
  ]);

  return {
    customers: customers.map(({ _count, bookingRequests, ...customer }) => ({
      ...customer,
      bookingCount: _count.bookingRequests,
      lastStay: bookingRequests[0] ?? null,
    })),
    total,
    page: input.page,
    pageSize: CUSTOMER_DIRECTORY_PAGE_SIZE,
  };
}
