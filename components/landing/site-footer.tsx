"use client";

import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { Separator } from "@/components/ui/separator";
import { WHATSAPP_COMMUNITY_URL } from "@/lib/community";
import { useLanguage } from "@/lib/i18n/language-provider";
import styles from "@/app/page.module.css";

export function SiteFooter() {
  const { t } = useLanguage();

  return (
    <footer className={styles.footer}>
      <Separator className={styles.footerSeparator} />
      <Logo compact />
      <div className={styles.footerCopy}>
        <p>{t("landing.footer")}</p>
        <Link href="/desafio">{t("daily.navLabel")}</Link>
        <Link href="/regras">{t("landing.rulesNav")}</Link>
        <Link href="/dicas">{t("landing.tipsNav")}</Link>
        <Link href="/palavras">{t("landing.wordsNav")}</Link>
        <Link href="/ranking">{t("landing.rankingNav")}</Link>
        <a
          href={WHATSAPP_COMMUNITY_URL}
          rel="noopener noreferrer"
          target="_blank"
        >
          {t("landing.communityNav")}
        </a>
        <Link href="/sobre">{t("landing.aboutNav")}</Link>
        <Link href="/privacidade">{t("landing.privacy")}</Link>
      </div>
    </footer>
  );
}
