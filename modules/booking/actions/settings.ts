"use server";

import "server-only";

import { z } from "zod";

import type { IntegrationProvider } from "@/generated/prisma/enums";
import { BookingSecretError } from "@/lib/booking/secrets";
import { createGravityFormsClient, GravityFormsError } from "@/lib/gravity-forms/client";
import { createHoldedClient, HoldedError } from "@/lib/holded/client";
import { createSmtpSender, SmtpError } from "@/lib/mail/smtp";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { bookingConfirmedMail } from "@/modules/booking/services/mail";
import { revalidatePath } from "next/cache";
import { calendarUrlSchema, fetchCalendarSource } from "@/modules/calendar/source";
import { parseCalendar } from "@/modules/calendar/ical";
import {
  GoogleCalendarError,
  verifyGoogleCalendarAccess,
} from "@/modules/calendar/services/google-calendar";
import {
  googleCalendarConfigSchema,
  parseGoogleServiceAccountJson,
} from "@/modules/calendar/schema";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import { GRAVITY_FORM_FIELD_KEYS, submittedSecret } from "@/modules/booking/schema";
import {
  IntegrationSettingsError,
  listIntegrationStatus,
  markIntegrationVerified,
  normalizeTaxId,
  readIntegrationConfig,
  resolveIntegration,
  saveIntegrationSettings,
  type IntegrationStatus,
} from "@/modules/booking/services/settings";

export type SettingsActionState =
  | { status: "idle" }
  | { status: "saved" }
  | { status: "verified" }
  | {
      status: "error";
      /** A code, never a provider message: those can echo the credential. */
      reason:
        | "unauthenticated"
        | "forbidden"
        | "invalid"
        | "storage_unavailable"
        | "authentication"
        | "connection"
        | "not_found"
        | "calendar_not_found"
        | "rejected"
        | "unknown";
    };

const providerSchema = z.enum([
  "HOLDED",
  "GRAVITY_FORMS",
  "BOOKING_MAIL",
  "CALENDAR_ICS",
  "GOOGLE_CALENDAR",
]);

const RATE_SKUS = ["dc30", "dc40", "dc60", "dc80", "pc30", "pc40", "pc60", "pc80"] as const;

const smtpFormSchema = z.object({
  host: z.string().min(1),
  port: z.coerce.number().int().min(1).max(65_535),
  secure: z.union([z.literal("true"), z.literal("false")]).transform((v) => v === "true"),
  username: z.string().min(1),
  fromEmail: z.email(),
  // Empty means "keep the stored credential" rather than "clear it".
  password: z.string().optional(),
});

function toErrorState(error: unknown): SettingsActionState {
  if (error instanceof AuthorizationError) {
    return { status: "error", reason: error.code };
  }
  if (error instanceof IntegrationSettingsError) {
    return { status: "error", reason: "invalid" };
  }
  if (error instanceof BookingSecretError) {
    return { status: "error", reason: "storage_unavailable" };
  }
  if (error instanceof GoogleCalendarError) {
    if (error.code === "invalid_credentials") return { status: "error", reason: "authentication" };
    if (error.code === "calendar_not_found")
      return { status: "error", reason: "calendar_not_found" };
    if (error.code === "unavailable") return { status: "error", reason: "connection" };
    return { status: "error", reason: "rejected" };
  }
  if (error instanceof SmtpError) {
    return { status: "error", reason: error.code };
  }
  if (error instanceof HoldedError || error instanceof GravityFormsError) {
    if (error.code === "unauthorized") {
      return { status: "error", reason: "authentication" };
    }
    if (error.code === "not_found") {
      return { status: "error", reason: "not_found" };
    }
    return {
      status: "error",
      reason:
        error.code === "unavailable" || error.code === "rate_limited" ? "connection" : "rejected",
    };
  }
  return { status: "error", reason: "unknown" };
}

export async function readIntegrationStatus(): Promise<IntegrationStatus[]> {
  await requireBookingActor("ADMINISTRATOR");
  return listIntegrationStatus();
}

export async function saveCalendarSettings(
  _previous: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    const actor = await requireBookingActor("ADMINISTRATOR");
    const input = formData.get("calendarUrl");
    const parsed = calendarUrlSchema.safeParse(input);
    if (!parsed.success) return { status: "error", reason: "invalid" };
    await saveIntegrationSettings({
      provider: "CALENDAR_ICS",
      config: {},
      secret: parsed.data,
      updatedById: actor.userId,
    });
    revalidatePath("/", "layout");
    return { status: "saved" };
  } catch (error) {
    return toErrorState(error);
  }
}

export async function saveGoogleCalendarSettings(
  _previous: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    const actor = await requireBookingActor("ADMINISTRATOR");
    const config = googleCalendarConfigSchema.safeParse({ calendarId: formData.get("calendarId") });
    const rawCredential = formData.get("serviceAccountJson");
    const hasCredential = typeof rawCredential === "string" && rawCredential.trim().length > 0;
    const serviceAccount = hasCredential ? parseGoogleServiceAccountJson(rawCredential) : null;
    if (!config.success || (hasCredential && !serviceAccount))
      return { status: "error", reason: "invalid" };

    await saveIntegrationSettings({
      provider: "GOOGLE_CALENDAR",
      config: config.data,
      ...(serviceAccount ? { secret: serviceAccount.raw } : {}),
      updatedById: actor.userId,
    });
    revalidatePath("/", "layout");
    return { status: "saved" };
  } catch (error) {
    return toErrorState(error);
  }
}

export async function saveBookingMailSettings(
  _previous: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    const actor = await requireBookingActor("ADMINISTRATOR");
    const parsed = smtpFormSchema.parse({
      host: formData.get("host"),
      port: formData.get("port"),
      secure: formData.get("secure") ?? "false",
      username: formData.get("username"),
      fromEmail: formData.get("fromEmail"),
      password: formData.get("password") ?? undefined,
    });

    const password = submittedSecret(parsed.password);

    await saveIntegrationSettings({
      provider: "BOOKING_MAIL",
      config: {
        host: parsed.host,
        port: parsed.port,
        secure: parsed.secure,
        username: parsed.username,
        fromEmail: parsed.fromEmail,
      },
      secret: password,
      updatedById: actor.userId,
    });

    logger.info(
      { event: "booking_settings_saved", provider: "BOOKING_MAIL", actorId: actor.userId },
      "booking integration settings saved",
    );

    return { status: "saved" };
  } catch (error) {
    return toErrorState(error);
  }
}

/**
 * Checks the credential now rather than when the first confirmation fails to
 * arrive. The mail test also sends the administrator a sample confirmation.
 */
export async function testIntegration(provider: IntegrationProvider): Promise<SettingsActionState> {
  try {
    const actor = await requireBookingActor("ADMINISTRATOR");
    const validated = providerSchema.parse(provider);

    if (validated === "CALENDAR_ICS") {
      const { secret } = await resolveIntegration("CALENDAR_ICS");
      try {
        const source = await fetchCalendarSource(secret);
        const now = new Date();
        parseCalendar(source, now, new Date(now.getTime() + 31 * 86400000));
      } catch {
        return { status: "error", reason: "connection" };
      }
    } else if (validated === "GOOGLE_CALENDAR") {
      const { config, secret } = await resolveIntegration("GOOGLE_CALENDAR");
      await verifyGoogleCalendarAccess(config, secret);
    } else if (validated === "BOOKING_MAIL") {
      const { config, secret } = await resolveIntegration("BOOKING_MAIL");
      const sender = createSmtpSender(
        {
          host: config.host,
          port: config.port,
          secure: config.secure,
          username: config.username,
          password: secret,
          fromEmail: config.fromEmail,
        },
        getEnv().PROJECT_NAME.trim(),
      );
      await sender.verify();
      const { email } = await db.user.findUniqueOrThrow({
        where: { id: actor.userId },
        select: { email: true },
      });
      await sender.send({
        to: email,
        ...bookingConfirmedMail(
          {
            customerName: "Grup d'exemple",
            startDate: new Date("2027-03-12T00:00:00Z"),
            endDate: new Date("2027-03-14T00:00:00Z"),
            headcount: 40,
            boardType: "SELF_CATERING",
            amountCents: 54_920,
          },
          { test: true },
        ),
      });
    } else if (validated === "HOLDED") {
      const { secret } = await resolveIntegration("HOLDED");
      await createHoldedClient(secret, undefined, "booking.integration-test").ping();
    } else {
      const { config, secret } = await resolveIntegration("GRAVITY_FORMS");
      await createGravityFormsClient({
        apiUrl: config.apiUrl,
        formId: config.formId,
        consumerKey: config.consumerKey,
        consumerSecret: secret,
      }).fetchEntriesAfter(null);
    }

    await markIntegrationVerified(validated);
    if (validated === "CALENDAR_ICS" || validated === "GOOGLE_CALENDAR")
      revalidatePath("/", "layout");

    return { status: "verified" };
  } catch (error) {
    const state = toErrorState(error);
    logger.warn(
      {
        event: "booking_integration_test_failed",
        provider,
        reason: state.status === "error" ? state.reason : "unknown",
      },
      "booking integration test failed",
    );

    return state;
  }
}

export async function saveHoldedSettings(
  _previous: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    const actor = await requireBookingActor("ADMINISTRATOR");

    const serviceIdsBySku = Object.fromEntries(
      RATE_SKUS.map((sku) => [sku, String(formData.get(`service.${sku}`) ?? "").trim()]).filter(
        ([, value]) => value.length > 0,
      ),
    );

    const parsed = z
      .object({
        advanceServiceId: z.string().trim().min(1).optional(),
        depositServiceId: z.string().trim().min(1).optional(),
        paymentMethodId: z.string().trim().min(1).optional(),
        negotiatedServiceId: z.string().trim().min(1).optional(),
        language: z.string().trim().min(2).max(5),
        apiKey: z.string().optional(),
      })
      .parse({
        advanceServiceId: formData.get("advanceServiceId") || undefined,
        depositServiceId: formData.get("depositServiceId") || undefined,
        paymentMethodId: formData.get("paymentMethodId") || undefined,
        negotiatedServiceId: formData.get("negotiatedServiceId") || undefined,
        language: formData.get("language") ?? "ca",
        apiKey: formData.get("apiKey") ?? undefined,
      });

    // One per line, however the operator separates them.
    const negotiatedTaxIds = [
      ...new Set(
        String(formData.get("negotiatedTaxIds") ?? "")
          .split(/[\n,;]/u)
          .map(normalizeTaxId)
          .filter((value) => value.length > 0),
      ),
    ];

    const apiKey = submittedSecret(parsed.apiKey);
    // The form no longer offers this, because Holded exposes no catalogue to
    // pick it from; carried over so saving does not silently discard it.
    const existing = await readIntegrationConfig("HOLDED");
    const mailTemplateId = existing?.mailTemplateId;

    await saveIntegrationSettings({
      provider: "HOLDED",
      config: {
        advanceServiceId: parsed.advanceServiceId,
        depositServiceId: parsed.depositServiceId,
        mailTemplateId: typeof mailTemplateId === "string" ? mailTemplateId : undefined,
        paymentMethodId: parsed.paymentMethodId,
        language: parsed.language,
        serviceIdsBySku,
        negotiatedServiceId: parsed.negotiatedServiceId,
        negotiatedTaxIds,
      },
      secret: apiKey,
      updatedById: actor.userId,
    });

    logger.info(
      { event: "booking_settings_saved", provider: "HOLDED", actorId: actor.userId },
      "booking integration settings saved",
    );

    return { status: "saved" };
  } catch (error) {
    return toErrorState(error);
  }
}

export async function saveGravityFormsSettings(
  _previous: SettingsActionState,
  formData: FormData,
): Promise<SettingsActionState> {
  try {
    const actor = await requireBookingActor("ADMINISTRATOR");

    const fieldMap = Object.fromEntries(
      GRAVITY_FORM_FIELD_KEYS.map((key) => [
        key,
        String(formData.get(`field.${key}`) ?? "").trim(),
      ]),
    );

    const parsed = z
      .object({
        apiUrl: z.url(),
        formId: z.string().trim().regex(/^\d+$/u),
        consumerKey: z.string().trim().min(1),
        consumerSecret: z.string().optional(),
      })
      .parse({
        apiUrl: formData.get("apiUrl"),
        formId: formData.get("formId"),
        consumerKey: formData.get("consumerKey"),
        consumerSecret: formData.get("consumerSecret") ?? undefined,
      });

    const consumerSecret = submittedSecret(parsed.consumerSecret);

    await saveIntegrationSettings({
      provider: "GRAVITY_FORMS",
      config: {
        apiUrl: parsed.apiUrl,
        formId: parsed.formId,
        consumerKey: parsed.consumerKey,
        fieldMap,
      },
      secret: consumerSecret ? consumerSecret : undefined,
      updatedById: actor.userId,
    });

    logger.info(
      { event: "booking_settings_saved", provider: "GRAVITY_FORMS", actorId: actor.userId },
      "booking integration settings saved",
    );

    return { status: "saved" };
  } catch (error) {
    return toErrorState(error);
  }
}
