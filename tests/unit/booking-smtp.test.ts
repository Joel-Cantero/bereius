// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const sendMail = vi.fn();
const verify = vi.fn();
const close = vi.fn();

vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({ sendMail, verify, close })),
  },
}));

import { createSmtpSender, SmtpError } from "@/lib/mail/smtp";

const credentials = {
  host: "mail.example.test",
  port: 587,
  secure: false,
  username: "hola@example.test",
  password: "super-secret-password",
  fromEmail: "hola@example.test",
};

function sender() {
  return createSmtpSender(credentials, "bereius");
}

describe("booking SMTP sender", () => {
  it("sends from the configured mailbox with the project as display name", async () => {
    sendMail.mockResolvedValueOnce({});

    await sender().send({
      to: "group@example.test",
      subject: "Booking confirmed",
      text: "Your booking is confirmed",
    });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: "bereius", address: "hola@example.test" },
        to: "group@example.test",
        replyTo: "hola@example.test",
      }),
    );
  });

  it("closes the connection even when sending fails", async () => {
    close.mockClear();
    sendMail.mockRejectedValueOnce(Object.assign(new Error("nope"), { code: "EAUTH" }));

    await expect(
      sender().send({ to: "group@example.test", subject: "s", text: "t" }),
    ).rejects.toBeInstanceOf(SmtpError);
    expect(close).toHaveBeenCalled();
  });

  it.each([
    [{ code: "EAUTH" }, "authentication"],
    [{ responseCode: 535 }, "authentication"],
    [{ code: "ECONNECTION" }, "connection"],
    [{ code: "ETIMEDOUT" }, "connection"],
    [{ code: "EENVELOPE" }, "rejected"],
    [{ responseCode: 550 }, "rejected"],
    [{ code: "WHATEVER" }, "unknown"],
  ])("classifies %j as %s", async (raw, expected) => {
    sendMail.mockRejectedValueOnce(Object.assign(new Error("failure"), raw));

    await expect(
      sender().send({ to: "group@example.test", subject: "s", text: "t" }),
    ).rejects.toMatchObject({ code: expected });
  });

  it("never echoes the credential or the server response in the error", async () => {
    sendMail.mockRejectedValueOnce(
      Object.assign(
        new Error("535 auth failed for user hola with password super-secret-password"),
        { code: "EAUTH" },
      ),
    );

    try {
      await sender().send({ to: "group@example.test", subject: "s", text: "t" });
      expect.unreachable("expected the send to fail");
    } catch (error) {
      const output = `${String(error)}${(error as Error).message}`;
      expect(output).not.toContain("super-secret-password");
      expect(output).not.toContain("535 auth failed");
    }
  });

  it("verifies the connection for the settings screen", async () => {
    verify.mockResolvedValueOnce(true);

    await expect(sender().verify()).resolves.toBeUndefined();
    expect(verify).toHaveBeenCalled();
  });

  it("reports an unreachable server on verification", async () => {
    verify.mockRejectedValueOnce(
      Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }),
    );

    await expect(sender().verify()).rejects.toMatchObject({ code: "connection" });
  });
});

describe("booking confirmation mail", () => {
  it("writes the confirmation in Catalan with the stay details", async () => {
    const { bookingConfirmedMail } = await import("@/modules/booking/services/mail");

    const mail = bookingConfirmedMail({
      customerName: "Grup d'exemple",
      startDate: new Date("2027-03-12T00:00:00Z"),
      endDate: new Date("2027-03-14T00:00:00Z"),
      headcount: 40,
      boardType: "SELF_CATERING",
      amountCents: 54_920,
    });

    expect(mail.subject).toMatch(/reserva/i);
    expect(mail.text).toContain("Grup d'exemple");
    expect(mail.text).toContain("12 de març del 2027");
    expect(mail.text).toContain("40");
    expect(mail.text).toMatch(/549,20\s€/);
    expect(mail.text).not.toMatch(/Your booking/);
  });
});

describe("booking cancellation mail", () => {
  it("writes the cancellation in Catalan with the reason, estimate number and stay details", async () => {
    const { bookingClosedMail } = await import("@/modules/booking/services/mail");

    const mail = bookingClosedMail("cancelled", {
      customerName: "Grup d'exemple",
      startDate: new Date("2027-03-12T00:00:00Z"),
      endDate: new Date("2027-03-14T00:00:00Z"),
      headcount: 40,
      boardType: "FULL_BOARD",
      estimateNumber: "P260042",
      reason: "  El grup ha anul·lat el viatge  ",
    });

    expect(mail.subject).toBe("Reserva cancel·lada: 12 de març del 2027 – 14 de març del 2027");
    expect(mail.text).toContain("Hola, Grup d'exemple:");
    expect(mail.text).toContain("Motiu: El grup ha anul·lat el viatge\n");
    expect(mail.text).toContain("- Pressupost: P260042");
    expect(mail.text).toContain("- Persones: 40");
    expect(mail.text).toContain("- Règim: Pensió completa");
    expect(mail.text).not.toMatch(/Your booking/);
  });

  it("leaves out the reason and estimate lines when there are none", async () => {
    const { bookingClosedMail } = await import("@/modules/booking/services/mail");

    const mail = bookingClosedMail("cancelled", {
      customerName: "Grup d'exemple",
      startDate: new Date("2027-03-12T00:00:00Z"),
      endDate: new Date("2027-03-14T00:00:00Z"),
      headcount: 40,
      boardType: "SELF_CATERING",
      estimateNumber: null,
      reason: "   ",
    });

    expect(mail.text).not.toContain("Motiu");
    expect(mail.text).not.toContain("Pressupost");
  });

  it("writes the rejection in Catalan with the same stay context", async () => {
    const { bookingClosedMail } = await import("@/modules/booking/services/mail");

    const mail = bookingClosedMail("rejected", {
      customerName: "Grup d'exemple",
      startDate: new Date("2027-03-12T00:00:00Z"),
      endDate: new Date("2027-03-14T00:00:00Z"),
      headcount: 25,
      boardType: "SELF_CATERING",
      reason: "La casa ja està ocupada",
    });

    expect(mail.subject).toBe("Sol·licitud de reserva no acceptada: 12 de març del 2027 – 14 de març del 2027");
    expect(mail.text).toContain("Motiu: La casa ja està ocupada");
    expect(mail.text).toContain("- Persones: 25");
    expect(mail.text).toContain("- Règim: Dret a cuina");
    expect(mail.text).not.toMatch(/We are sorry/);
  });
});
