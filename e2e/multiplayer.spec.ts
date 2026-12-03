import { expect, test, type BrowserContext, type Page } from "@playwright/test";

test("dois jogadores entram e completam uma rodada sincronizada", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  await host.goto("/");
  await host.getByLabel("Qual é o teu nome?").fill("Ana");
  await host.getByText("Personalizar avatar, cor e tema").click();
  await host.getByRole("button", { name: "Foguete" }).click();
  await host.getByRole("button", { name: "Coral" }).click();
  await host.getByRole("button", { name: "Atlântico" }).click();
  await expect(host.locator("html")).toHaveAttribute("data-theme", "atlantic");
  await host.getByRole("button", { name: "Criar uma sala" }).click();
  await expect(host).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);
  const code = host.url().split("/").at(-1)!;

  await guest.goto(`/sala/${code}`);
  await guest.getByLabel("O teu nome").fill("Beto");
  await guest.getByRole("button", { name: "Coroa" }).click();
  await guest.getByRole("button", { name: "Entrar na sala" }).click();
  await expect(guest).toHaveURL(new RegExp(`/sala/${code}$`));
  await expect(host.getByText("Beto", { exact: true })).toBeVisible();
  await expect(host.locator('[data-avatar-id="rocket"]').first()).toBeVisible();
  await expect(host.locator('[data-avatar-id="crown"]').first()).toBeVisible();
  await host
    .getByRole("button", { name: "Diminuir número de rodadas" })
    .click();
  await expect(guest.getByText("Jogadores: 2 · Rodadas: 1")).toBeVisible();
  expect(
    await host.evaluate((roomCode) => {
      const session = JSON.parse(
        localStorage.getItem(`jogastop:player:${roomCode}`) ?? "{}",
      ) as { color?: string };
      return session.color;
    }, code),
  ).toBe("#D96C4D");
  expect(await host.evaluate(() => localStorage.getItem("jogastop:theme"))).toBe(
    "atlantic",
  );

  await expect(host.getByText("Tu decides", { exact: true })).toBeVisible();
  await host.getByRole("button", { name: "Preparar primeira rodada" }).click();
  await expect(
    host.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
  await host.getByRole("button", { name: /^A/ }).click();

  await expect(
    guest.getByRole("button", { name: /^Faltam \d+ para gritar STOP$/ }),
  ).toBeVisible();
  await expect(
    host.getByRole("heading", { name: "Preenche tudo antes do STOP." }),
  ).toBeVisible();
  await expect(
    host.getByRole("button", { name: /^Faltam \d+ para gritar STOP$/ }),
  ).toBeVisible();

  const answers = ["Ana", "Angola", "Arroz", "Actor", "Antílope"];
  const answerInputs = host.getByPlaceholder("A...");
  await expect(answerInputs).toHaveCount(answers.length);
  for (const [index, answer] of answers.entries()) {
    await answerInputs.nth(index).fill(answer);
  }

  await host.getByRole("button", { name: "Gritar STOP" }).click();
  await expect(host.getByText("Fim de jogo", { exact: true })).toBeVisible();
  await expect(guest.getByText("Fim de jogo", { exact: true })).toBeVisible();
  await expect(host.getByText("Beto", { exact: true }).first()).toBeVisible();
  await expect(guest.getByText("Ana", { exact: true }).first()).toBeVisible();

  await hostContext.close();
  await guestContext.close();
});

test("envia eventos de performance para criação, entrada, STOP e voto", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  await captureAnalyticsEvents(hostContext);
  await captureAnalyticsEvents(guestContext);
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  await host.goto("/");
  await host.getByLabel("Qual é o teu nome?").fill("Ana");
  await host.getByRole("button", { name: "Criar uma sala" }).click();
  await expect(host).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);
  const code = host.url().split("/").at(-1)!;

  await guest.goto(`/sala/${code}`);
  await guest.getByLabel("O teu nome").fill("Beto");
  await guest.getByRole("button", { name: "Entrar na sala" }).click();
  await expect(host.getByText("Beto", { exact: true })).toBeVisible();

  await host.getByRole("button", { name: "Preparar primeira rodada" }).click();
  await expect(
    host.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
  await host.getByRole("button", { name: /^A/ }).click();

  const answerInputs = host.getByPlaceholder("A...");
  await expect(answerInputs).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    await answerInputs.nth(index).fill("Azzzzzz");
  }

  await host.getByRole("button", { name: "Gritar STOP" }).click();
  await expect(guest.getByRole("button", { name: "Aceitar" }).first()).toBeVisible();
  await expect(guest.getByText("Resumo da rodada")).toBeVisible();
  await expect(guest.getByText("Quem parou")).toBeVisible();
  await expect(guest.getByText("Quem completou")).toBeVisible();
  await expect(guest.getByText("Falta votar").first()).toBeVisible();
  await expect(guest.getByText("Ainda sem votos").first()).toBeVisible();
  await guest.getByRole("button", { name: "Aceitar" }).first().click();
  await expect(guest.getByText(/Beto \(tu\) aceitou/).first()).toBeVisible();

  await expect
    .poll(() => readAnalyticsEventNames(host))
    .toEqual(
      expect.arrayContaining([
        "room_created",
        "round_started",
        "letter_chosen",
        "stop_pressed",
      ]),
    );
  await expect
    .poll(() => readAnalyticsEventNames(guest))
    .toEqual(expect.arrayContaining(["room_joined", "vote_cast"]));

  await hostContext.close();
  await guestContext.close();
});

test("reflecte o STOP rapidamente mesmo quando o SSE falha", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  await guest.route("**/api/rooms/*/events", (route) => route.abort());

  await host.goto("/");
  await host.getByLabel("Qual é o teu nome?").fill("Ana");
  await host.getByRole("button", { name: "Criar uma sala" }).click();
  await expect(host).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);
  const code = host.url().split("/").at(-1)!;

  await guest.goto(`/sala/${code}`);
  await guest.getByLabel("O teu nome").fill("Beto");
  await guest.getByRole("button", { name: "Entrar na sala" }).click();

  await host.getByRole("button", { name: "Preparar primeira rodada" }).click();
  await expect(
    host.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
  await host.getByRole("button", { name: /^A/ }).click();

  await expect(
    guest.getByRole("button", { name: /^Faltam \d+ para gritar STOP$/ }),
  ).toBeVisible({ timeout: 8_000 });

  const answers = ["Ana", "Angola", "Arroz", "Actor", "Antílope"];
  const answerInputs = host.getByPlaceholder("A...");
  await expect(answerInputs).toHaveCount(answers.length);
  for (const [index, answer] of answers.entries()) {
    await answerInputs.nth(index).fill(answer);
  }

  const stoppedAt = Date.now();
  await host.getByRole("button", { name: "Gritar STOP" }).click();
  await expect(
    guest.getByRole("heading", { name: "Palavras na mesa. Pontos a contar." }),
  ).toBeVisible({ timeout: 2_800 });
  expect(Date.now() - stoppedAt).toBeLessThan(2_800);

  await hostContext.close();
  await guestContext.close();
});

test("permite alternar e persistir o idioma da interface", async ({ page }) => {
  await page.goto("/");

  await page.getByLabel("Idioma").selectOption("en");
  await expect(page.getByRole("heading", { name: /Think fast/ })).toBeVisible();

  await page.getByLabel("Language").selectOption("fr");
  await expect(page.getByRole("heading", { name: /Pense vite/ })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: /Pense vite/ })).toBeVisible();

  await page.getByLabel("Langue").selectOption("pt");
  await expect(page.getByRole("heading", { name: /Pensa rápido/ })).toBeVisible();
});

test("recupera a partida após fechar e reabrir o navegador", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto("/");
  await page.getByLabel("Qual é o teu nome?").fill("Dina");
  await page.getByText("Personalizar avatar, cor e tema").click();
  await page.getByRole("button", { name: "Chama" }).click();
  await page.getByRole("button", { name: "Criar uma sala" }).click();
  await expect(page).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);
  const code = page.url().split("/").at(-1)!;

  await expect(page.getByText("Tu decides", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage))).toContain(
    `jogastop:player:${code}`,
  );

  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(`/sala/${code}`);
  await expect(reopened.getByText("Tu decides", { exact: true })).toBeVisible();
  await expect(reopened.locator('[data-avatar-id="flame"]').first()).toBeVisible();
  await expect(reopened.getByLabel("O teu nome")).toHaveCount(0);

  await context.setOffline(true);
  await expect(reopened.getByText("Ligação perdida")).toBeVisible();
  await context.setOffline(false);
  await expect(reopened.getByText("Ligação perdida")).toBeHidden();

  await reopened.goto("/");
  await expect(
    reopened.getByRole("button", { name: `Continuar na sala ${code}` }),
  ).toBeVisible();

  await context.close();
});

test("valida convite, sons e revanche com os mesmos jogadores", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Qual é o teu nome?").fill("Ana");
  await page.getByRole("button", { name: "Criar uma sala" }).click();

  await expect(
    page.getByRole("button", { name: "Convidar no WhatsApp" }).first(),
  ).toBeVisible();
  await page.evaluate(() => {
    window.open = ((url?: string | URL) => {
      window.sessionStorage.setItem("test:last-opened-url", String(url));
      return null;
    }) as typeof window.open;
  });
  await page.getByRole("button", { name: "Convidar no WhatsApp" }).first().click();
  const whatsappUrl = await page.evaluate(() =>
    window.sessionStorage.getItem("test:last-opened-url"),
  );
  expect(whatsappUrl).toContain("https://wa.me/?text=");
  expect(decodeURIComponent(whatsappUrl!)).toContain("Vamos jogar STOP online!");

  await expect(
    page.getByRole("button", { name: "Desactivar sons" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Desactivar sons" }).click();
  await expect(page.getByRole("button", { name: "Activar sons" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("jogastop:sounds"))).toBe(
    "off",
  );
  await page.getByRole("button", { name: "Activar sons" }).click();

  await page.getByRole("button", { name: "Preparar primeira rodada" }).click();
  await expect(
    page.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^A/ }).click();

  const answerInputs = page.getByPlaceholder("A...");
  await expect(answerInputs).toHaveCount(5);
  const answers = ["Ana", "Angola", "Arroz", "Actor", "Antílope"];
  for (const [index, answer] of answers.entries()) {
    await answerInputs.nth(index).fill(answer);
  }
  await page.getByRole("button", { name: "Gritar STOP" }).click();
  await expect(page.getByText("Fim de jogo", { exact: true })).toBeVisible();
  await expect(page.getByText("Joguei no jogastop.ao").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Partilhar imagem" }),
  ).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Transferir PNG" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^jogastop-[A-Z0-9]+\.png$/);

  await expect(page.getByRole("button", { name: "Iniciar revanche" })).toBeVisible();
  await page.getByRole("button", { name: "Iniciar revanche" }).click();

  await expect(page.getByText("Ana (tu)", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Preparar primeira rodada" }),
  ).toBeVisible();
});

test("permite ao anfitrião definir o número de rodadas", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Qual é o teu nome?").fill("Ana");
  await page.getByRole("button", { name: "Criar uma sala" }).click();

  await page
    .getByRole("button", { name: "Aumentar número de rodadas" })
    .click();
  await expect(page.getByText("Definido pelo anfitrião")).toBeVisible();
  await expect(page.getByText("Jogadores: 1 · Rodadas: 2")).toBeVisible();

  await page.getByRole("button", { name: "Preparar primeira rodada" }).click();
  await expect(
    page.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^A/ }).click();

  const answers = ["Ana", "Angola", "Arroz", "Actor", "Antílope"];
  const answerInputs = page.getByPlaceholder("A...");
  for (const [index, answer] of answers.entries()) {
    await answerInputs.nth(index).fill(answer);
  }
  await page.getByRole("button", { name: "Gritar STOP" }).click();
  await page
    .getByRole("button", { name: "Escolher letra da próxima rodada" })
    .click();

  await expect(page.getByText(/Rodada 2 de 2/)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
});

test("permite ao anfitrião criar categorias próprias", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Qual é o teu nome?").fill("Ana");
  await page.getByRole("button", { name: "Criar uma sala" }).click();

  await page.getByLabel("Criar categoria").fill("Marcas");
  await page.getByRole("button", { name: "Adicionar" }).click();

  await expect(page.getByText("Marcas", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("6 seleccionadas")).toBeVisible();

  await page.getByRole("button", { name: "Preparar primeira rodada" }).click();
  await expect(
    page.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^A/ }).click();

  await expect(page.getByRole("button", { name: "Marcas" })).toBeVisible();
  await expect(page.getByPlaceholder("A...")).toHaveCount(6);
});

test("mantém acções e controlos flutuantes separados em ecrãs compactos", async ({
  page,
}) => {
  await page.setViewportSize({ width: 584, height: 500 });
  await page.goto("/");
  await page.getByLabel("Qual é o teu nome?").fill("Lia");
  await page.getByRole("button", { name: "Criar uma sala" }).click();

  const sound = await page
    .getByRole("button", { name: "Desactivar sons" })
    .boundingBox();
  const language = await page.getByLabel("Idioma").boundingBox();

  expect(sound).not.toBeNull();
  expect(language).not.toBeNull();
  // Right-hand stack, bottom to top: sound, language (then quick messages).
  expect(language!.y + language!.height).toBeLessThan(sound!.y);

  await page.goto("/");
  const createRoom = await page
    .getByRole("button", { name: "Criar uma sala" })
    .boundingBox();
  const resumeRoom = await page
    .getByRole("button", { name: /Continuar na sala/ })
    .boundingBox();

  expect(createRoom).not.toBeNull();
  expect(resumeRoom).not.toBeNull();
  expect(resumeRoom!.y).toBeGreaterThan(createRoom!.y + createRoom!.height + 8);
});

test("mantém o lobby directo e o STOP sempre visível no mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/");
  await page.getByLabel("Qual é o teu nome?").fill("Lia");
  await page.getByRole("button", { name: "Criar uma sala" }).click();

  const quickStart = page
    .getByRole("button", { name: "Preparar primeira rodada" })
    .first();
  await expect(quickStart).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Convidar no WhatsApp" }).first(),
  ).toBeVisible();

  await quickStart.click();
  await expect(
    page.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^A/ }).click();

  const stopButton = page.getByRole("button", {
    name: /^Faltam \d+ para gritar STOP$/,
  });
  await expect(stopButton).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(stopButton).toBeVisible();

  const stopBox = await stopButton.boundingBox();
  expect(stopBox).not.toBeNull();
  expect(stopBox!.y).toBeGreaterThanOrEqual(0);
  expect(stopBox!.y + stopBox!.height).toBeLessThanOrEqual(640);
});

test("mantém a landing page legível sem cortar conteúdo em ecrãs compactos", async ({
  page,
}) => {
  for (const width of [320, 375, 584]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/");

    const clippedElements = await page.locator("main *").evaluateAll((elements) =>
      elements
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          let parent = element.parentElement;
          let insideHorizontalScroller = false;

          while (parent) {
            const overflow = window.getComputedStyle(parent).overflowX;
            if (overflow === "auto" || overflow === "scroll") {
              insideHorizontalScroller = true;
              break;
            }
            parent = parent.parentElement;
          }

          return (
            !insideHorizontalScroller &&
            (rect.left < -1 || rect.right > window.innerWidth + 1)
          );
        })
        .map((element) => ({
          tag: element.tagName,
          text: element.textContent?.trim().slice(0, 50),
        })),
    );

    expect(clippedElements).toEqual([]);
    await expect(page.getByRole("heading", { name: /Pensa rápido/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Criar uma sala" })).toBeVisible();
  }
});

test("mostra o loading do jogastop enquanto cria a sala", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Qual é o teu nome?").fill("Ana");
  await page.route("**/api/rooms", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });

  await page.getByRole("button", { name: "Criar uma sala" }).click();

  await expect(
    page.getByRole("status", { name: "A criar a tua sala..." }),
  ).toBeVisible();
  await expect(page.locator('[aria-label="jogastop"]').last()).toBeVisible();
  await expect(page).toHaveURL(/\/sala\/[A-Z0-9]+$/);
  await expect(page.getByText("Sala criada")).toBeVisible();
});

test("expõe PWA instalável e regista o service worker", async ({
  page,
  request,
}) => {
  const manifestResponse = await request.get("/manifest.webmanifest");
  const manifest = (await manifestResponse.json()) as {
    name: string;
    short_name: string;
    display: string;
    icons: Array<{ src: string; sizes: string; purpose: string }>;
  };

  expect(manifestResponse.ok()).toBe(true);
  expect(manifest).toMatchObject({
    name: "jogastop - Jogo Stop Online",
    short_name: "jogastop",
    display: "standalone",
  });
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sizes: "192x192" }),
      expect.objectContaining({ sizes: "512x512", purpose: "maskable" }),
    ]),
  );

  const workerResponse = await request.get("/sw.js");
  expect(workerResponse.ok()).toBe(true);
  expect(workerResponse.headers()["cache-control"]).toContain("no-cache");
  expect(workerResponse.headers()["service-worker-allowed"]).toBe("/");
  await expect(workerResponse.text()).resolves.toContain(
    "networkFirstNavigation",
  );

  const appResponse = await request.get("/");
  expect(appResponse.headers()["x-jogastop-app"]).toBe("1");

  const instagramLogo = await request.get(
    "/brand/jogastop-logo-instagram.png",
  );
  expect(instagramLogo.ok()).toBe(true);
  expect(instagramLogo.headers()["content-type"]).toContain("image/png");

  // On localhost sw.js unregisters itself and never caches (see public/sw.js),
  // so only its registration is checked here; offline mode can only be tried
  // on a deployed URL.
  const workerStarted = page.context().waitForEvent("serviceworker");
  await page.goto("/");
  const worker = page.context().serviceWorkers()[0] ?? (await workerStarted);
  expect(new URL(worker.url()).pathname).toBe("/sw.js");

  await page.evaluate(() => {
    const installEvent = new Event("beforeinstallprompt", { cancelable: true });
    Object.defineProperties(installEvent, {
      prompt: {
        value: async () => {
          window.sessionStorage.setItem("test:pwa-prompted", "1");
        },
      },
      userChoice: {
        value: Promise.resolve({ outcome: "accepted", platform: "web" }),
      },
    });
    window.dispatchEvent(installEvent);
  });

  await page.getByRole("button", { name: "Instalar", exact: true }).click();
  expect(await page.evaluate(() => sessionStorage.getItem("test:pwa-prompted"))).toBe(
    "1",
  );
});

test("expõe o código de verificação do Google AdSense", async ({ request }) => {
  const response = await request.get("/");
  const html = await response.text();

  expect(response.ok()).toBe(true);
  expect(html).toContain(
    "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9068523374327625",
  );
  expect(html).toContain("crossorigin");

  const roomResponse = await request.get("/sala/ABCDE");
  const roomHtml = await roomResponse.text();

  expect(roomResponse.ok()).toBe(true);
  expect(roomHtml).not.toContain(
    "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9068523374327625",
  );
});

test("publica a autorização do Google AdSense em ads.txt", async ({
  request,
}) => {
  const response = await request.get("/ads.txt");

  expect(response.ok()).toBe(true);
  await expect(response.text()).resolves.toContain(
    "google.com, pub-9068523374327625, DIRECT, f08c47fec0942fa0",
  );
});

test("publica metadata SEO, robots e sitemap públicos", async ({ request }) => {
  const home = await request.get("/");
  const html = await home.text();

  expect(home.ok()).toBe(true);
  expect(html).toContain("jogastop | Jogo Stop Online");
  expect(html).toContain('property="og:title"');
  expect(html).toContain("https://jogastop.ao");
  expect(html).toContain("application/ld+json");

  const robots = await request.get("/robots.txt");
  const robotsText = await robots.text();
  expect(robots.ok()).toBe(true);
  expect(robotsText).toContain("Disallow: /api/");
  expect(robotsText).toContain("Disallow: /sala/");
  expect(robotsText).toContain("Sitemap: https://jogastop.ao/sitemap.xml");

  const sitemap = await request.get("/sitemap.xml");
  const sitemapText = await sitemap.text();
  expect(sitemap.ok()).toBe(true);
  expect(sitemapText).toContain("<loc>https://jogastop.ao</loc>");
  expect(sitemapText).toContain("<loc>https://jogastop.ao/privacidade</loc>");
});

test("publica a política de privacidade e consentimento nos três idiomas", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Privacidade e consentimento" }).click();

  await expect(page).toHaveURL(/\/privacidade$/);
  await expect(
    page.getByRole("heading", {
      name: "Política de Privacidade do jogastop",
    }),
  ).toBeVisible();
  await expect(page.getByText("O site integra Google AdSense")).toBeVisible();
  await expect(page.getByText("Vercel Web Analytics").first()).toBeVisible();

  await page.getByLabel("Idioma").selectOption("en");
  await expect(
    page.getByRole("heading", {
      name: "jogastop Privacy Policy",
    }),
  ).toBeVisible();

  await page.getByLabel("Language").selectOption("fr");
  await expect(
    page.getByRole("heading", {
      name: "Politique de confidentialité de jogastop",
    }),
  ).toBeVisible();
});

async function captureAnalyticsEvents(context: BrowserContext) {
  await context.addInitScript(() => {
    const windowWithAnalytics = window as typeof window & {
      __jogastopAnalyticsEvents?: unknown[][];
      va?: (...args: unknown[]) => void;
    };

    windowWithAnalytics.__jogastopAnalyticsEvents = [];
    windowWithAnalytics.va = (...args: unknown[]) => {
      windowWithAnalytics.__jogastopAnalyticsEvents?.push(args);
    };
  });
}

async function readAnalyticsEventNames(page: Page) {
  return page.evaluate(() => {
    const windowWithAnalytics = window as typeof window & {
      __jogastopAnalyticsEvents?: unknown[][];
    };

    return (windowWithAnalytics.__jogastopAnalyticsEvents ?? [])
      .filter((event) => event[0] === "event")
      .map((event) => {
        const payload = event[1] as { name?: string };
        return payload.name;
      })
      .filter((name): name is string => typeof name === "string");
  });
}

test("dois desconhecidos encontram-se numa sala pública que arranca sozinha", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const players = await Promise.all(
    ["Ana", "Beto"].map(async (name) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto("/");
      await page.getByLabel("Qual é o teu nome?").fill(name);
      return { context, page };
    }),
  );
  const [first, second] = players.map((player) => player.page);

  await first.getByRole("button", { name: /Jogar com desconhecidos/ }).click();
  await expect(first).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);
  await expect(first.getByText("Sala pública", { exact: true })).toBeVisible();
  await expect(first.getByText(/À espera de mais jogadores/)).toBeVisible();
  await expect(
    first.getByRole("button", { name: "Preparar primeira rodada" }),
  ).toHaveCount(0);
  if (process.env.E2E_SHOTS) {
    await first.screenshot({ path: `${process.env.E2E_SHOTS}/1-a-espera.png`, fullPage: true });
  }

  await second.getByRole("button", { name: /Jogar com desconhecidos/ }).click();
  await expect(second).toHaveURL(first.url());
  await expect(first.getByText("Beto", { exact: true })).toBeVisible();
  await expect(second.getByText(/A partida começa em \d+s/)).toBeVisible();
  await expect(first.getByText(/A partida começa em \d+s/)).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await second.screenshot({ path: `${process.env.E2E_SHOTS}/2-contagem.png`, fullPage: true });
    await first.screenshot({ path: `${process.env.E2E_SHOTS}/3-contagem-anfitriao.png` });
  }

  await expect(
    first.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible({ timeout: 40_000 });

  await Promise.all(players.map((player) => player.context.close()));
});

test("mensagens rápidas aparecem a todos durante a partida e desaparecem", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  await host.goto("/");
  await host.getByLabel("Qual é o teu nome?").fill("Ana");
  await host.getByRole("button", { name: "Criar uma sala" }).click();
  await expect(host).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);
  const code = host.url().split("/").at(-1)!;

  await guest.goto(`/sala/${code}`);
  await guest.getByLabel("O teu nome").fill("Beto");
  await guest.getByRole("button", { name: "Entrar na sala" }).click();
  await expect(host.getByText("Beto", { exact: true })).toBeVisible();
  await host.getByRole("button", { name: "Preparar primeira rodada" }).click();
  await expect(
    host.getByRole("heading", { name: "O comando é teu." }),
  ).toBeVisible();

  await guest.getByRole("button", { name: "Mensagens rápidas" }).click();
  if (process.env.E2E_SHOTS) {
    await guest.screenshot({ path: `${process.env.E2E_SHOTS}/4-menu-mensagens.png` });
  }
  await guest
    .getByRole("menuitem", { name: "É a tua vez de escolher a letra!" })
    .click();

  const bubble = host.getByText("É a tua vez de escolher a letra!");
  await expect(bubble).toBeVisible();
  await expect(host.getByText("Beto", { exact: true }).first()).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await host.screenshot({ path: `${process.env.E2E_SHOTS}/5-mensagem-recebida.png` });
  }
  await expect(bubble).toBeHidden({ timeout: 10_000 });

  await hostContext.close();
  await guestContext.close();
});

test("o botão de mensagens não tapa o som nem o idioma", async ({ page }) => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 360, height: 640 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await page.getByLabel("Qual é o teu nome?").fill("Lia");
    await page.getByRole("button", { name: "Criar uma sala" }).click();
    await expect(page).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);

    const chat = (await page
      .getByRole("button", { name: "Mensagens rápidas" })
      .boundingBox())!;
    const language = (await page.getByLabel("Idioma").boundingBox())!;
    const sound = (await page
      .getByRole("button", { name: "Desactivar sons" })
      .boundingBox())!;

    expect(chat.y + chat.height).toBeLessThanOrEqual(language.y);
    expect(language.y + language.height).toBeLessThanOrEqual(sound.y);
    if (process.env.E2E_SHOTS) {
      await page.screenshot({
        path: `${process.env.E2E_SHOTS}/6-botoes-${viewport.width}.png`,
      });
    }
  }
});

test("sai uma letra ao calhas quando o comandante não escolhe", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  await host.goto("/");
  await host.getByLabel("Qual é o teu nome?").fill("Ana");
  await host.getByRole("button", { name: "Criar uma sala" }).click();
  await expect(host).toHaveURL(/\/sala\/[A-Z0-9]{5}$/);
  const code = host.url().split("/").at(-1)!;

  await guest.goto(`/sala/${code}`);
  await guest.getByLabel("O teu nome").fill("Beto");
  await guest.getByRole("button", { name: "Entrar na sala" }).click();
  await expect(host.getByText("Beto", { exact: true })).toBeVisible();
  await host.getByRole("button", { name: "Preparar primeira rodada" }).click();

  await expect(host.getByText(/Tens \d+s para escolher/)).toBeVisible();
  await expect(guest.getByText(/Ana tem \d+s para escolher/)).toBeVisible();
  if (process.env.E2E_SHOTS) {
    await host.screenshot({ path: `${process.env.E2E_SHOTS}/7-prazo-comandante.png` });
    await guest.setViewportSize({ width: 360, height: 640 });
    await guest.screenshot({ path: `${process.env.E2E_SHOTS}/8-prazo-telemovel.png` });
  }

  // Nobody picks: the round must start on its own for both players.
  for (const page of [host, guest]) {
    await expect(
      page.getByRole("heading", { name: "Preenche tudo antes do STOP." }),
    ).toBeVisible({ timeout: 30_000 });
  }

  await hostContext.close();
  await guestContext.close();
});
