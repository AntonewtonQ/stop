"use client";

import { ArrowUpRight, MessageCircle } from "lucide-react";

import styles from "@/app/page.module.css";
import { WHATSAPP_COMMUNITY_URL } from "@/lib/community";
import { useLanguage } from "@/lib/i18n/language-provider";
import { GamePreview } from "./game-preview";
import { RoomActions } from "./room-actions";

export function HeroSection() {
  const { t } = useLanguage();

  return (
    <section className={styles.hero} id="jogar">
      <div className={styles.heroCopy}>
        <a
          className={styles.eyebrow}
          href={WHATSAPP_COMMUNITY_URL}
          rel="noopener noreferrer"
          target="_blank"
        >
          <MessageCircle aria-hidden className={styles.eyebrowIcon} />
          {t("landing.communityBadge")}
          <ArrowUpRight aria-hidden className={styles.eyebrowArrow} />
        </a>
        <h1>
          {t("landing.heroTitle")}
          <span>{t("landing.heroTitleAccent")}</span>
        </h1>
        <p className={styles.lead}>{t("landing.heroLead")}</p>
        <RoomActions />
      </div>

      <GamePreview />
    </section>
  );
}
