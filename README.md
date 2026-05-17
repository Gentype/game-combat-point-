# PSX-CS — Counter-Strike 1.6 × PSX × Cartoon 4D

Минимальный демо-стартер игры в стиле CS 1.6 с эстетикой PSX/PS1 и
«cartoon 4D» шейдером: low-poly модели, jitter‑вершины, цветовая
квантизация, vignette, toon-flat‑shading. Боты CT/T с разными уровнями
сложности, оффлайн‑режим и онлайн‑комнаты по коду через Socket.IO.

## Структура

```
psx-cs/
├── public/                  # фронтенд (статика)
│   ├── index.html           # меню + игровой экран
│   ├── styles.css           # PSX‑стилизация UI
│   ├── assets/              # сюда положи свои .glb/.gltf (ct.glb, t.glb, weapon.glb, bomb.glb)
│   └── js/
│       ├── ui_menu.js       # меню, лобби, комната
│       ├── main.js          # three.js сцена, шейдеры, игрок, цикл матча
│       ├── ai_bots.js       # state-машина ботов, сложность Easy/Medium/Hard
│       └── network.js       # Socket.IO клиент (создание/вход в комнату по коду)
├── server-node/             # локальный сервер (Node.js + Socket.IO)
│   ├── server.js
│   └── package.json
└── server-py/               # тот же сервер, но FastAPI + python-socketio (для деплоя)
    ├── app/main.py
    └── pyproject.toml
```

## Локальный запуск (Node.js)

```bash
cd server-node
npm install
npm start
# → откроется http://localhost:3000
```

Сервер раздаёт `public/` и обслуживает Socket.IO‑комнаты.

## Локальный запуск (Python / FastAPI)

```bash
cd server-py
poetry install
poetry run uvicorn app.main:app --reload --port 8000
# Клиент должен указать window.PSX_BACKEND = "http://localhost:8000"
```

## Управление

| Клавиша        | Действие                |
|----------------|-------------------------|
| W A S D        | движение                |
| Мышь           | поворот (нужен pointer-lock — кликни в окно) |
| ЛКМ            | стрельба                |
| Space          | прыжок                  |
| R              | перезарядка             |
| ESC            | пауза / меню            |

## Добавление своих моделей

В `public/js/main.js` есть таблица `ASSET`:

```js
const ASSET = {
  character_ct: "assets/ct.glb",
  character_t:  "assets/t.glb",
  weapon:       "assets/weapon.glb",
  bomb:         "assets/bomb.glb",
};
```

Положи файлы в `public/assets/`. Если файла нет — используется
процедурная low-poly fallback‑модель.

## Сложность ботов

В лобби выбери Easy / Medium / Hard. Сохраняется в `localStorage`.

| Уровень | Реакция | Точность | Скорость | Особенности                       |
|--------:|--------:|---------:|---------:|-----------------------------------|
| Easy    | 1.2с    | 45%      | 2.2 м/с  | большие задержки, частые промахи  |
| Medium  | 0.55с   | 72%      | 3.2 м/с  | поиск позиций, стрейф             |
| Hard    | 0.18с   | 92%      | 4.2 м/с  | прячется за укрытия, регенерация  |

## Онлайн / Оффлайн

* **Создать онлайн** → сервер генерит 6-значный код типа `ABC123`.
* **Войти по коду** → подключение в ту же комнату.
* **Оффлайн** → играть только с локальными ботами (без сети).

## Деплой

Frontend деплоится как статический сайт. Backend (FastAPI + Socket.IO)
деплоится отдельно — нужно в `index.html` указать:

```html
<script>window.PSX_BACKEND = "https://your-backend.fly.dev";</script>
```

См. `server-py/` для развёрнутого варианта.

## Лицензия

MIT — используй и развивай как угодно.
