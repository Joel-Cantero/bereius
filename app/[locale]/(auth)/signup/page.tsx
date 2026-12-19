import { redirect } from "next/navigation";

import { getLoginPathForLocale } from "@/modules/login/schema";
import { parseSignupLocale } from "@/modules/signup/schema";

type SignupPageProps = { params: Promise<{ locale: string }> };

/** Registration is closed; legacy signup links lead to sign-in. */
export default async function SignupPage({ params }: SignupPageProps) {
  redirect(getLoginPathForLocale(parseSignupLocale((await params).locale)));
}
