# Sons do jogo

Põe em `public/sounds/` os ficheiros MP3 com estes nomes exactos. Um ficheiro que falte é
substituído pelo bip sintetizado em `lib/game/sounds.ts`.

| Ficheiro      | Quando toca                                        | Duração ideal |
| ------------- | -------------------------------------------------- | ------------- |
| `start.mp3`   | A letra foi escolhida e a rodada começa            | 0,5–1,5 s     |
| `tick.mp3`    | Cada um dos últimos 5 segundos da rodada           | < 0,2 s       |
| `stop.mp3`    | Alguém gritou STOP                                 | 0,5–1,5 s     |
| `message.mp3` | Chegou uma mensagem rápida                         | < 0,5 s       |
| `nudge.mp3`   | Alguém te avisou "É a tua vez de escolher a letra" | 0,5–1 s       |

Dicas: MP3 a 128 kbps em mono chega e pesa pouco. Normaliza o volume dos
ficheiros entre si; o volume final de cada um ajusta-se em `SOUND_VOLUME`.
