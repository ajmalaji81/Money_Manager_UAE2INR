'use strict';
/* Icon library.
   Icons are stored as strings:  "e:🍔" emoji  |  "b:sbi" colour badge  |  "i:data:image/png;base64,…" imported image.
   Bank/payment badges are colour tiles with the initials, NOT the official logos (those are trademarked).
   To use a real logo, import its image in the icon picker. */
const BANKS = [
  // [key, text, name, background, text colour, group]
  ['sbi','SBI','State Bank of India','#1b4f9c','#fff','in'], ['hdfc','HDFC','HDFC Bank','#004c8f','#fff','in'],
  ['icici','ICICI','ICICI Bank','#f37021','#fff','in'], ['axis','AXIS','Axis Bank','#97144d','#fff','in'],
  ['kotak','Kotak','Kotak Mahindra Bank','#ed1c24','#fff','in'], ['pnb','PNB','Punjab National Bank','#a6192e','#ffc20e','in'],
  ['bob','BoB','Bank of Baroda','#f26522','#fff','in'], ['canara','Canara','Canara Bank','#0072bc','#ffd100','in'],
  ['union','UBI','Union Bank of India','#d71920','#fff','in'], ['boi','BoI','Bank of India','#0b5ea8','#fff','in'],
  ['indian','IB','Indian Bank','#173f85','#ffc20e','in'], ['idfc','IDFC','IDFC FIRST Bank','#9d1d27','#fff','in'],
  ['yes','YES','YES Bank','#0069b4','#fff','in'], ['indus','IndusInd','IndusInd Bank','#9c1f3d','#fff','in'],
  ['federal','FED','Federal Bank','#1b4e9b','#ffd100','in'], ['uco','UCO','UCO Bank','#005aab','#fff','in'],
  ['central','CBI','Central Bank of India','#d62027','#fff','in'], ['iob','IOB','Indian Overseas Bank','#003f87','#fff','in'],
  ['bandhan','Bandhan','Bandhan Bank','#e31e24','#fff','in'], ['rbl','RBL','RBL Bank','#1f4e8c','#fff','in'],
  ['sib','SIB','South Indian Bank','#00a0e3','#fff','in'], ['kvb','KVB','Karur Vysya Bank','#8e1b2d','#fff','in'],
  ['kbl','KBL','Karnataka Bank','#0a4d9c','#fff','in'], ['post','Post','India Post / IPPB','#e11d27','#fff','in'],
  ['enbd','ENBD','Emirates NBD','#003a70','#fff','ae'], ['adcb','ADCB','Abu Dhabi Commercial Bank','#d4202c','#fff','ae'],
  ['fab','FAB','First Abu Dhabi Bank','#0a2b4e','#fff','ae'], ['mashreq','Mashreq','Mashreq Bank','#f26b21','#fff','ae'],
  ['rak','RAK','RAKBANK','#e2231a','#fff','ae'], ['adib','ADIB','Abu Dhabi Islamic Bank','#00513f','#d4af37','ae'],
  ['dib','DIB','Dubai Islamic Bank','#00833e','#fff','ae'], ['cbd','CBD','Commercial Bank of Dubai','#c8102e','#fff','ae'],
  ['wio','Wio','Wio Bank','#111111','#fff','ae'], ['nbf','NBF','National Bank of Fujairah','#1d3f8a','#fff','ae'],
  ['sibuae','SIB','Sharjah Islamic Bank','#006b3f','#fff','ae'], ['hsbc','HSBC','HSBC','#db0011','#fff','ae'],
  ['scb','SC','Standard Chartered','#0473ea','#fff','ae'], ['citi','Citi','Citibank','#056dae','#fff','ae'],
  ['paytm','Paytm','Paytm','#00baf2','#002e6e','pay'], ['phonepe','PhonePe','PhonePe','#5f259f','#fff','pay'],
  ['gpay','GPay','Google Pay','#4285f4','#fff','pay'], ['bhim','BHIM','BHIM','#f47216','#fff','pay'],
  ['upi','UPI','UPI','#0b7a3b','#fff','pay'], ['amazonpay','Amzn','Amazon Pay','#ff9900','#111','pay'],
  ['cred','CRED','CRED','#111111','#fff','pay'], ['wu','WU','Western Union','#ffdd00','#111','pay'],
  ['wise','Wise','Wise','#9fe870','#163300','pay'], ['remitly','Remitly','Remitly','#2b5cff','#fff','pay'],
  ['xoom','Xoom','Xoom','#1a73e8','#fff','pay'], ['lulu','Lulu','Lulu Exchange','#00833e','#fff','pay'],
  ['ansari','Ansari','Al Ansari Exchange','#00548b','#fff','pay'], ['visa','VISA','Visa card','#1a1f71','#f7b600','pay'],
  ['mc','MC','Mastercard','#eb001b','#fff','pay'], ['rupay','RuPay','RuPay card','#1a3a8a','#f58220','pay']
];
const EMOJI_GROUPS = [
  ['Money & bills', '💰 💵 💴 💶 💷 💳 🏦 🧾 💸 🪙 📈 📉 💹 🧮 📊 🏧 💲 🤑 🏷️ 🔖 📑 📝 🧧 💱 🪪'],
  ['Shopping – Girls', '🛍️ 👗 👚 👠 👡 👢 👜 👛 👝 💄 💅 💍 👒 🎀 🧴 🌸 💐 👙 🩱 🩰 🧣 🧤 👑 💎 🧸 🎁 🍰 🧁 💇‍♀️ 💆‍♀️ 💃 🪞 🕶️ 👭 🧼 🛒'],
  ['Shopping – Boys', '👔 👕 👖 🧥 👞 👟 🥾 🧢 🕶️ ⌚ 🎮 🕹️ 🎧 📱 💻 🖥️ ⌨️ 🖱️ 📷 🔧 🔨 🪛 ⚽ 🏏 🏀 🏎️ 🏍️ 🚲 💈 🎸 🏋️ ⛳ 🎣 🛒 🧔 🧴'],
  ['Food & grocery', '🛒 🥦 🥕 🍎 🍌 🍇 🍉 🥭 🥛 🍞 🧀 🥚 🍗 🥩 🐟 🍚 🍜 🍕 🍔 🌮 🍣 🍩 ☕ 🍵 🧃 🥤 🍺 🍷 🧂 🌶️ 🍽️ 🥡 🍦'],
  ['Home & bills', '🏠 🏡 🛋️ 🛏️ 🚿 🧹 🧺 🔌 💡 🔥 💧 📶 📞 🧯 🪴 🔑 🛠️ 🧽 🪣 🚰 📺 🧊 🏢'],
  ['Transport', '🚗 🚕 🚌 🚇 🚆 ✈️ 🚢 🛵 🏍️ 🚲 ⛽ 🅿️ 🚦 🛣️ 🚖 🚚 🚁 🛫 🧳'],
  ['Health & care', '💊 🏥 🩺 🦷 👓 💉 🧘 🏃 💇 💆 🧴 🩹 🧬 🏋️'],
  ['Education & work', '🎓 📚 ✏️ 💼 🖥️ 🏢 📎 🗂️ 🧑‍💼 👨‍🏫 📐 🔬 🧪'],
  ['Fun & travel', '🎬 🎵 🎤 🎮 🎟️ 🎡 🏖️ 🏝️ 🗺️ ⛺ 📸 🎂 🎉 🪔 🕌 🛕 🏨 🎯 🎲 🎳 ⛱️'],
  ['Family & pets', '👪 👶 🧒 👵 👴 🐶 🐱 🐾 🍼 🧸 💑 🤝 🙏'],
  ['Other', '⭐ ❤️ 🔔 📦 🎁 ⚙️ 📌 🧩 📁 🌍 🇦🇪 🇮🇳 ✅ ❓ 🔒 🌙 ☀️']
].map(([n, s]) => [n, s.split(' ')]);
