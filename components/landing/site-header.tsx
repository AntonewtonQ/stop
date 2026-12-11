"use client";

import Link from "next/link";

import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { WHATSAPP_COMMUNITY_URL } from "@/lib/community";
import { useLanguage } from "@/lib/i18n/language-provider";
import styles from "@/app/page.module.css";

export function SiteHeader() {
  const { t } = useLanguage();

  return (
    <header className={styles.header}>
      <a href="#" aria-label={t("landing.homeAria")}>
        <Logo />
      </a>

      <nav className={styles.nav} aria-label={t("landing.navAria")}>
        <a className={styles.navAnchor} href="#pontuacao">
          {t("landing.scoreNav")}
        </a>
        <a className={styles.navAnchor} href="#como-jogar">
          {t("landing.howNav")}
        </a>
        <Link href="/desafio">{t("daily.navLabel")}</Link>
        <Link href="/ranking">{t("landing.rankingNav")}</Link>
        <a
          href={WHATSAPP_COMMUNITY_URL}
          rel="noopener noreferrer"
          target="_blank"
          title={t("landing.communityNav")}
        >
          {t("landing.communityShort")}
        </a>
      </nav>

      <Button asChild variant="outline" className={styles.headerCta}>
        <a href="#jogar">{t("landing.playNow")}</a>
      </Button>
    </header>
  );
}
