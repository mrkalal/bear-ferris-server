# 🐻 Bear Ferris Wheel — Game Server + Admin Panel

Ye Bear Ferris Wheel game ka **server** hai. Game file (HTML) sirf dikhawa hai —
asli coin cut/add, result aur winning control isi server par hota hai, isliye user cheat nahi kar sakta.

## Kya-kya hai

- **Round system:** har 30 second betting, phir result/spin, phir naya round (time panel se badal sakte ho)
- **Items aur multiplier:** Chicken x45, Fish x25, Meat x15, Shrimp x10, Tomato x5, Carrot x5, Corn x3, Cabbage x2
- **Salad / Pizza side bet:** Salad = veg items (Tomato/Carrot/Corn/Cabbage), Pizza = non-veg (Chicken/Fish/Meat/Shrimp).
  Side bet par x2 milta hai + har bet ka 5% **pool** me jama hota hai; jeetne wali side ke users me pool bant jata hai.
- **Winning / profit control:** Admin panel me **RTP %** set karo. 85 matlab total bet ka ~85% users ko wapas, ~15% company profit (long term). Profit control strength 0 = pura random.
- **Admin panel:** `/admin` — aaj ka/total profit, pool, actual RTP, round history, top users, saari settings.
- **Demo page:** `/demo` — server test karne ke liye.
- **YOSHI panel integration:** har bet ka record YOSHI panel ke **Games → User Game Record** format me banta hai
  (user, game, round, bet, result, settlement) aur settlement ke baad panel API ko bheja jata hai.
  Developer ko sirf YOSHI panel ke Games/Integration wale API URL + secret dene hain (neeche dekho).

## Chalana (local test)

```bash
npm install
npm start
```

- Demo game: http://localhost:3000/demo
- Admin panel: http://localhost:3000/admin (password `.env` me `ADMIN_PASSWORD`, default `change-me` — **badal lena**)

## Render par lagana

1. Ye folder GitHub par dalo, Render par **Web Service** banao (Node, build `npm install`, start `npm start`).
2. Environment variables set karo: `ADMIN_PASSWORD`, `DEMO_MODE=0` (real app ke liye), aur YOSHI wale variables.
3. Paid plan rakho taaki server soye nahi (round hamesha chalna chahiye).

## Real coin kese chalega (developer ka kaam)

Abhi `DEMO_MODE=1` me demo wallet hai (har user ko 1,00,000 demo coin).
Real app coin ke liye developer YOSHI/app backend me 3 API dega aur unka URL server ko dega:

```
YOSHI_API_URL=https://<app-backend>     # iske aage /game/balance, /game/debit, /game/credit call hoga
YOSHI_API_SECRET=<secret>               # har call me X-Game-Secret header jayega
YOSHI_RECORD_URL=https://<yoshi-panel>/api/games/record   # User Game Record yaha bheja jayega
APP_AUTH_URL=https://<app-backend>/game/verify-token       # user token check
DEMO_MODE=0
```

Poora API format **API.md** me hai — wo file developer ko de do.

## Dhyaan do

- Data abhi `data.json` file me save hota hai (chhote scale ke liye thik). Users badhne par developer ko database (Mongo/Postgres) lagana hoga.
- Admin password aur secret kabhi chat/GitHub par mat dalo, sirf hosting ke environment variables me rakho.
- Winning control ka matlab guarantee nahi hai — RTP long term average hai, ek round me bada payout bhi ja sakta hai. Panel me **Max payout per round** set karke risk kam kar sakte ho.
