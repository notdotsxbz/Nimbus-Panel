"use client";
import Link from "next/link";
import {usePortalContent} from "@/components/portal-content";
export default function TermsPage(){const {content,error}=usePortalContent();return <main className="mx-auto min-h-dvh max-w-3xl p-5 py-14"><Link href="/" className="btn-ghost">← Back to Nimbus</Link><article className="glass-raised mt-6 rounded-3xl p-6 sm:p-10"><h1 className="text-3xl font-semibold">Terms and Conditions</h1>{content?.termsUpdatedAt&&<p className="mt-2 text-sm text-muted">Last updated {new Date(content.termsUpdatedAt).toLocaleDateString()}</p>}<div className="mt-8 whitespace-pre-wrap break-words text-sm leading-7">{error||(!content?"Loading…":content.terms||"The hosting provider has not published its terms yet.")}</div></article></main>}
