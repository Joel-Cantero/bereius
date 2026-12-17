import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: { customer: { findMany: mocks.findMany, count: mocks.count } },
}));

import {
  CUSTOMER_DIRECTORY_PAGE_SIZE,
  listBookingCustomers,
} from "@/modules/customers/services/booking-directory";

describe("booking customer directory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findMany.mockResolvedValue([
      {
        id: "customer-1",
        name: "Berea Guest",
        taxId: "B123",
        email: "guest@example.test",
        _count: { bookingRequests: 2 },
        bookingRequests: [
          {
            id: "booking-1",
            startDate: new Date("2026-01-02T00:00:00.000Z"),
            endDate: new Date("2026-01-05T00:00:00.000Z"),
          },
        ],
      },
    ]);
    mocks.count.mockResolvedValue(1);
  });

  it("searches across customer details and maps the latest stay with a page offset", async () => {
    const result = await listBookingCustomers({ search: " Berea ", page: 2 });
    const expectedWhere = {
      OR: [
        { name: { contains: "Berea", mode: "insensitive" } },
        { taxId: { contains: "BEREA" } },
        { email: { contains: "Berea", mode: "insensitive" } },
      ],
    };

    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expectedWhere,
        skip: CUSTOMER_DIRECTORY_PAGE_SIZE,
        take: CUSTOMER_DIRECTORY_PAGE_SIZE,
      }),
    );
    expect(mocks.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(result).toMatchObject({
      total: 1,
      page: 2,
      pageSize: CUSTOMER_DIRECTORY_PAGE_SIZE,
      customers: [
        {
          id: "customer-1",
          bookingCount: 2,
          lastStay: {
            id: "booking-1",
            startDate: new Date("2026-01-02T00:00:00.000Z"),
            endDate: new Date("2026-01-05T00:00:00.000Z"),
          },
        },
      ],
    });
  });
});
