# Bear Ferris Wheel — Developer API / Integration Guide

Game code: `bear_ferris_wheel`. Server: Node + Express + Socket.IO.
App game ko WebView me kholega aur user id + token bhejega, jaise:
`game.html?user=USER_ID&name=NAME&token=TOKEN` — game client server se Socket.IO/REST par baat karega.

## 1. Game client → Game server

### REST
| Method | Path | Kaam |
|---|---|---|
| GET | `/health` | server check |
| GET | `/api/config` | items, multiplier, chips, min/max bet |
| GET | `/api/state` | current round, phase, secondsLeft, totals, pool |
| GET | `/api/balance?userId=&token=` | user balance |
| POST | `/api/bet` | bet lagao |
| GET | `/api/history?userId=` | user ki bet history |
| GET | `/api/rounds` | pichle rounds ke result |
| GET | `/api/integration/records?userId=` | YOSHI User Game Record format me records (pull) |

`POST /api/bet` body:
```json
{ "userId": "1001101", "name": "MS HART", "token": "<app token>", "item": "chicken", "amount": 5000 }
```
`item`: `chicken|fish|meat|shrimp|tomato|carrot|corn|cabbage|salad|pizza`
Response: `{ "ok": true, "balance": 95000, "roundId": "R12", "bet": {...} }` ya `{ "ok": false, "error": "..." }`

### Socket.IO events
- Server → client: `state` (har second), `betPlaced`, `result` (`{roundId, result:{item,label,multiplier,side,totalBet,totalPayout,winners[]}}`)
- Client → server: `bet` with `{userId,name,token,item,amount}` + ack callback

## 2. Game server → YOSHI / App backend (developer ko ye API banani hai)

Environment: `YOSHI_API_URL`, `YOSHI_API_SECRET` (header `X-Game-Secret`), `APP_AUTH_URL`, `YOSHI_RECORD_URL`, `DEMO_MODE=0`.

### Token verify — `POST APP_AUTH_URL`
Request: `{ "token": "...", "userId": "1001101" }`
Response: `{ "ok": true, "userId": "1001101", "name": "MS HART" }`

### Balance / Debit / Credit — `POST YOSHI_API_URL/game/balance|debit|credit`
```json
{ "userId": "1001101", "amount": 5000, "ref": "bear-ferris:R12:bet", "game": "bear-ferris" }
```
Response: `{ "ok": true, "balance": 95000 }` — balance kam ho to debit par `{ "ok": false, "error": "Insufficient coins" }`.
**Important:** `ref` ko idempotency key ki tarah rakho — same ref dobara aaye to coin dobara mat kato/jodo.

### User Game Record — `POST YOSHI_RECORD_URL`
Har bet ka settlement ke baad ek record YOSHI panel **Games → User Game Record** me jayega.
Panel ke Games/Integration section se jo endpoint/secret mile, wahi `YOSHI_RECORD_URL` / `YOSHI_API_SECRET` me dalo.
Agar record API band ho to server record queue me rakh ke har minute dobara bhejta hai; `recordId` se duplicate rokna.

```json
{
  "recordId": "bear-ferris:R12:ab12cd34",
  "user":  { "id": "1001101", "name": "MS HART" },
  "game":  { "code": "bear_ferris_wheel", "name": "Bear Ferris Wheel" },
  "round": { "id": "R12", "startedAt": "2026-12-21T08:00:00.000Z", "settledAt": "2026-12-21T08:00:30.000Z" },
  "bet":   { "item": "chicken", "amount": 5000, "multiplier": 45, "placedAt": "2026-12-21T08:00:10.000Z" },
  "result":{ "item": "fish", "label": "Fish", "side": "pizza" },
  "settlement": { "winAmount": 0, "profit": -5000, "status": "LOSE", "balanceAfter": 95000 }
}
```
`settlement.status`: `WIN` / `LOSE`. `profit` user ke hisab se hai (win − bet).
Panel chahe to `GET /api/integration/records` se bhi records pull kar sakta hai.

## 3. Admin panel
`/admin` — login password `ADMIN_PASSWORD` env se. RTP %, profit control, round time, chips,
min/max bet, salad/pizza multiplier, pool %, max payout, game on/off, profit/history sab yahi se.

## 4. Rules summary
- Betting 30s (panel se change), phir result.
- Multiplier: chicken 45, fish 25, meat 15, shrimp 10, tomato 5, carrot 5, corn 3, cabbage 2.
- Salad (veg) / Pizza (non-veg) side bet: x2 + pool share. Pool = har bet ka 5% (panel se change).
- Result server decide karta hai RTP target ke hisab se; client par koi coin logic nahi.
