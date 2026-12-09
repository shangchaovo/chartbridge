// Discovery metadata only. Every chart still comes from the existing public feed adapters.
import { cryptoVenueInstrument } from '../src/crypto-venues.js';
const groups = [
  ['crypto', 'BINANCE', 'USDT', 'crypto', [
    ['LTCUSDT','莱特币 Litecoin / USDT'],['LINKUSDT','Chainlink / USDT'],['AVAXUSDT','Avalanche / USDT'],
    ['DOTUSDT','Polkadot / USDT'],['TRXUSDT','波场 TRON / USDT'],['BCHUSDT','比特币现金 Bitcoin Cash / USDT'],
    ['UNIUSDT','Uniswap / USDT'],['ATOMUSDT','Cosmos / USDT'],['NEARUSDT','NEAR Protocol / USDT'],
    ['APTUSDT','Aptos / USDT'],['ARBUSDT','Arbitrum / USDT'],['OPUSDT','Optimism / USDT'],
    ['SUIUSDT','Sui / USDT'],['TONUSDT','Toncoin / USDT'],['PEPEUSDT','Pepe / USDT'],
    ['SHIBUSDT','柴犬币 Shiba Inu / USDT'],['AAVEUSDT','Aave / USDT'],['FILUSDT','Filecoin / USDT'],
    ['ETCUSDT','以太经典 Ethereum Classic / USDT'],['XLMUSDT','恒星币 Stellar / USDT'],
    ['ICPUSDT','Internet Computer / USDT'],['INJUSDT','Injective / USDT'],['HBARUSDT','Hedera / USDT'],
    ['RENDERUSDT','Render / USDT'],['TAOUSDT','Bittensor / USDT'],['BTCUSDC','比特币 Bitcoin / USDC'],['ETHUSDC','以太坊 Ethereum / USDC'],
  ]],
  ['us', 'NASDAQ', 'USD', 'stock', [
    ['PANW','派拓网络 Palo Alto Networks'],['PLTR','帕兰提尔 Palantir'],['COIN','Coinbase'],['MSTR','微策略 Strategy'],
    ['AVGO','博通 Broadcom'],['INTC','英特尔 Intel'],['MU','美光 Micron'],['QCOM','高通 Qualcomm'],
    ['ARM','安谋 Arm'],['ASML','阿斯麦 ASML'],['ADBE','奥多比 Adobe'],['NFLX','奈飞 Netflix'],
    ['COST','好市多 Costco'],['PEP','百事 PepsiCo'],['CSCO','思科 Cisco'],['PYPL','PayPal'],
    ['CRWD','CrowdStrike'],['FTNT','飞塔 Fortinet'],['SNPS','新思科技 Synopsys'],['CDNS','楷登 Cadence'],
    ['INTU','Intuit'],['TXN','德州仪器 Texas Instruments'],['AMAT','应用材料 Applied Materials'],
    ['LRCX','泛林 Lam Research'],['KLAC','科磊 KLA'],['ADSK','欧特克 Autodesk'],['SBUX','星巴克 Starbucks'],
    ['BIDU','百度 Baidu'],['JD','京东 JD.com'],['PDD','拼多多 PDD Holdings'],['BILI','哔哩哔哩 Bilibili'],['NTES','网易 NetEase'],
    ['HOOD','Robinhood'],['NET','Cloudflare'],['DDOG','Datadog'],['MDB','MongoDB'],['ZS','Zscaler'],
    ['OKLO','Oklo'],['SMCI','超微电脑 Super Micro'],['DELL','戴尔 Dell'],['HPQ','惠普 HP'],
    ['WDC','西部数据 Western Digital'],['STX','希捷 Seagate'],['GRAB','Grab'],['EA','艺电 Electronic Arts'],
    ['TTWO','Take-Two Interactive'],['RBLX','Roblox'],['U','Unity'],['TWLO','Twilio'],['MRVL','迈威尔 Marvell'],
    ['ADI','亚德诺 ADI'],['NXPI','恩智浦 NXP'],['TER','泰瑞达 Teradyne'],['ON','安森美 onsemi'],
    ['GFS','格芯 GlobalFoundries'],
  ]],
  ['us', 'NYSE', 'USD', 'stock', [
    ['TSM','台积电 TSMC'],['BABA','阿里巴巴 Alibaba'],['NIO','蔚来 NIO'],['XPEV','小鹏汽车 XPeng'],
    ['ORCL','甲骨文 Oracle'],['CRM','赛富时 Salesforce'],['IBM','国际商业机器 IBM'],['SNOW','Snowflake'],
    ['JPM','摩根大通 JPMorgan Chase'],['BAC','美国银行 Bank of America'],['GS','高盛 Goldman Sachs'],
    ['V','维萨 Visa'],['MA','万事达 Mastercard'],['BRK-B','伯克希尔 Berkshire Hathaway B'],
    ['WMT','沃尔玛 Walmart'],['KO','可口可乐 Coca-Cola'],['DIS','迪士尼 Walt Disney'],['MCD','麦当劳 McDonald’s'],
    ['NKE','耐克 Nike'],['BA','波音 Boeing'],['CAT','卡特彼勒 Caterpillar'],['GE','通用电气 GE Aerospace'],
    ['XOM','埃克森美孚 Exxon Mobil'],['CVX','雪佛龙 Chevron'],['JNJ','强生 Johnson & Johnson'],
    ['LLY','礼来 Eli Lilly'],['UNH','联合健康 UnitedHealth'],['PFE','辉瑞 Pfizer'],['ABBV','艾伯维 AbbVie'],
    ['UBER','Uber'],['ABNB','爱彼迎 Airbnb'],['SHOP','Shopify'],['SQ','Block (Square)'],['RIVN','Rivian'],
    ['F','福特 Ford'],['GM','通用汽车 General Motors'],['LMT','洛克希德·马丁 Lockheed Martin'],
    ['RTX','雷神技术 RTX'],['NOC','诺斯罗普·格鲁曼 Northrop Grumman'],['T','AT&T'],['VZ','Verizon'],
    ['CMCSA','康卡斯特 Comcast'],['PM','菲利普·莫里斯 Philip Morris'],['MO','奥驰亚 Altria'],
    ['MRK','默沙东 Merck'],['BMY','百时美施贵宝 Bristol-Myers Squibb'],['AMGN','安进 Amgen'],
    ['GILD','吉利德 Gilead'],['MS','摩根士丹利 Morgan Stanley'],['C','花旗 Citigroup'],
    ['WFC','富国银行 Wells Fargo'],['SCHW','嘉信理财 Charles Schwab'],['BLK','贝莱德 BlackRock'],
    ['PGR','Progressive'],['UPS','联合包裹 UPS'],['FDX','联邦快递 FedEx'],['LDOS','Leidos'],
    ['PLD','安博 Prologis'],
  ]],
  ['us', 'NYSE ARCA', 'USD', 'etf', [
    ['VOO','先锋标普 500 ETF'],['VTI','先锋全美股市 ETF'],['DIA','道琼斯 ETF'],['IWM','罗素 2000 ETF'],
    ['GLD','黄金 ETF SPDR Gold'],['SLV','白银 ETF iShares Silver'],
    ['HYG','高收益债 ETF'],['XLF','金融板块 ETF'],['XLE','能源板块 ETF'],['XLK','科技板块 ETF'],
    ['XLV','医疗板块 ETF'],['ARKK','方舟创新 ETF'],['EEM','新兴市场 ETF'],
    ['FXI','中国大盘股 ETF'],['KWEB','中国互联网 ETF'],
  ]],
  ['us', 'NASDAQ', 'USD', 'etf', [['TLT','美国长期国债 ETF'],['IEF','美国中期国债 ETF'],['SMH','半导体 ETF VanEck'],['SOXX','半导体 ETF iShares']]],
  ['us', 'AMEX', 'USD', 'etf', [['QQQM','纳指 100 ETF Invesco'],['SCHD','股息红利 ETF Schwab'],['VUG','成长股 ETF Vanguard'],['EFA','发达市场 ETF'],['VIG','股息增长 ETF'],['PFF','优先股 ETF'],['XLI','工业板块 ETF'],['XLY','可选消费 ETF'],['XLU','公用事业 ETF'],['XME','金属矿业 ETF'],['XLRE','房地产 ETF'],['IBIT','比特币 ETF iShares'],['FBTC','比特币 ETF Fidelity']]],
  ['hk', 'HKEX', 'HKD', 'stock', [
    ['9999.HK','网易 NetEase'],['9888.HK','百度 Baidu'],['1024.HK','快手 Kuaishou'],['9626.HK','哔哩哔哩 Bilibili'],
    ['2015.HK','理想汽车 Li Auto'],['9868.HK','小鹏汽车 XPeng'],['1211.HK','比亚迪 BYD'],['0175.HK','吉利汽车 Geely'],
    ['2318.HK','中国平安'],['1299.HK','友邦保险 AIA'],['0388.HK','香港交易所 HKEX'],['0941.HK','中国移动'],
    ['0883.HK','中国海洋石油 CNOOC'],['0857.HK','中国石油'],['1398.HK','工商银行'],['0939.HK','建设银行'],
    ['3988.HK','中国银行'],['3968.HK','招商银行'],['0981.HK','中芯国际 SMIC'],['0669.HK','创科实业 Techtronic'],
    ['2269.HK','药明生物 WuXi Biologics'],['1928.HK','金沙中国 Sands China'],['0016.HK','新鸿基地产'],
    ['1109.HK','华润置地'],['1055.HK','中国中铁'],['0728.HK','中国电信'],['1113.HK','长实集团'],
    ['6690.HK','海尔智家'],['9633.HK','农夫山泉'],['6969.HK','思摩尔国际'],['2020.HK','安踏体育'],
  ]],
  ['hk', 'HKEX', 'HKD', 'etf', [['2800.HK','盈富基金 Tracker Fund'],['2828.HK','恒生中国企业 ETF'],['3033.HK','南方恒生科技 ETF']]],
  ['forex', 'FX', 'CAD', 'forex', [['CAD=X','美元 / 加元 USD/CAD']]],
  ['forex', 'FX', 'USD', 'forex', [['NZDUSD=X','新西兰元 / 美元 NZD/USD'],['USDCHF=X','美元 / 瑞士法郎 USD/CHF']]],
  ['forex', 'FX', 'JPY', 'forex', [['EURJPY=X','欧元 / 日元 EUR/JPY'],['GBPJPY=X','英镑 / 日元 GBP/JPY'],['AUDJPY=X','澳元 / 日元 AUD/JPY'],['CHFJPY=X','瑞士法郎 / 日元 CHF/JPY'],['NZDJPY=X','新西兰元 / 日元 NZD/JPY'],['CADJPY=X','加元 / 日元 CAD/JPY']]],
  ['forex', 'FX', 'GBP', 'forex', [['EURGBP=X','欧元 / 英镑 EUR/GBP'],['GBPCHF=X','英镑 / 瑞士法郎 GBP/CHF'],['GBPAUD=X','英镑 / 澳元 GBP/AUD'],['GBPCAD=X','英镑 / 加元 GBP/CAD'],['GBPNZD=X','英镑 / 新西兰元 GBP/NZD']]],
  ['forex', 'FX', 'CHF', 'forex', [['EURCHF=X','欧元 / 瑞士法郎 EUR/CHF']]],
  ['forex', 'FX', 'AUD', 'forex', [['EURAUD=X','欧元 / 澳元 EUR/AUD'],['AUDNZD=X','澳元 / 新西兰元 AUD/NZD']]],
  ['forex', 'FX', 'CNH', 'forex', [['CNH=X','美元 / 离岸人民币 USD/CNH']]],
  ['forex', 'FX', 'SGD', 'forex', [['SGD=X','美元 / 新加坡元 USD/SGD']]],
  ['forex', 'FX', 'MXN', 'forex', [['USDMXN=X','美元 / 墨西哥比索 USD/MXN']]],
  ['forex', 'FX', 'HKD', 'forex', [['HKD=X','美元 / 港元 USD/HKD']]],
  ['futures', 'NYMEX', 'USD', 'futures', [['NG=F','天然气 Natural Gas'],['BZ=F','布伦特原油 Brent'],['PL=F','铂金 Platinum'],['PA=F','钯金 Palladium'],['HO=F','取暖油 Heating Oil'],['RB=F','汽油 RBOB']]],
  ['futures', 'CBOT', 'USD', 'futures', [['YM=F','道琼斯 E-mini'],['ZB=F','美国长期国债期货'],['ZN=F','美国十年期国债期货'],['ZF=F','美国五年期国债期货'],['ZC=F','玉米 Corn'],['ZW=F','小麦 Wheat'],['ZS=F','大豆 Soybeans'],['ZM=F','豆粕 Soybean Meal'],['ZL=F','豆油 Soybean Oil']]],
  ['futures', 'CME', 'USD', 'futures', [['RTY=F','罗素 2000 E-mini'],['LE=F','活牛 Live Cattle'],['HE=F','瘦肉猪 Lean Hogs']]],
  ['futures', 'ICE', 'USD', 'futures', [['KC=F','咖啡 Coffee'],['SB=F','原糖 Sugar'],['CC=F','可可 Cocoa'],['CT=F','棉花 Cotton'],['DX-Y.NYB','美元指数期货 US Dollar Index']]],
  ['indices', 'HKEX', 'HKD', 'index', [['^HSCE','恒生中国企业指数'],['^HSTE','恒生科技指数 Hang Seng TECH']]],
  ['indices', 'NASDAQ', 'USD', 'index', [['^NDX','纳斯达克 100 指数'],['^SOX','费城半导体指数 SOX'],['^NBI','纳斯达克生物技术指数']]],
  ['indices', 'NYSE', 'USD', 'index', [['^NYA','纽约证券交易所综合指数 NYSE Composite']]],
  ['indices', 'CBOE', 'USD', 'index', [['^VIX','波动率指数 VIX']]],
  ['indices', 'FTSE', 'GBP', 'index', [['^FTSE','英国富时 100 指数']]],
  ['indices', 'XETRA', 'EUR', 'index', [['^GDAXI','德国 DAX 指数'],['^STOXX50E','欧洲斯托克 50 指数']]],
  ['indices', 'PARIS', 'EUR', 'index', [['^FCHI','法国 CAC 40 指数']]],
  ['indices', 'SIX', 'CHF', 'index', [['^SSMI','瑞士市场指数 SMI']]],
  ['indices', 'OSAKA', 'JPY', 'index', [['^N225','日经 225 指数']]],
  ['indices', 'KRX', 'KRW', 'index', [['^KS11','韩国综合指数 KOSPI']]],
  ['indices', 'TAIWAN', 'TWD', 'index', [['^TWII','台湾加权指数']]],
  ['indices', 'ASX', 'AUD', 'index', [['^AXJO','澳洲标普 ASX 200 指数']]],
  ['indices', 'NSE', 'INR', 'index', [['^NSEI','印度 Nifty 50 指数']]],
  ['indices', 'BSE', 'INR', 'index', [['^BSESN','印度孟买 SENSEX 指数']]],
  ['indices', 'SGX', 'SGD', 'index', [['^STI','新加坡海峡时报指数']]],
  ['indices', 'IDX', 'IDR', 'index', [['^JKSE','印尼雅加达综合指数']]],
];

export const EXTRA_SYMBOLS = Object.freeze(groups.flatMap(([market, exchange, currency, type, rows]) =>
  rows.map(([symbol, name]) => Object.freeze({ symbol, name, market, exchange, currency, type, provider: market === 'crypto' ? 'binance' : 'yahoo' }))));

export function lookupCode(query) {
  let symbol = String(query).trim().toUpperCase();
  const venue = cryptoVenueInstrument(symbol);
  if (venue) return venue;
  if (/^\d{4,5}$/.test(symbol) || /^(?:HKEX:)?\d{1,5}\.HK$/.test(symbol)) symbol = `${Number(symbol.replace(/^HKEX:/, '').replace(/\.HK$/, '')).toString().padStart(4, '0')}.HK`;
  else symbol = symbol.replace(/^(NASDAQ|NYSE|AMEX|ARCA|BATS|BINANCE):/, '');
  if (/^OKX:[A-Z0-9]{1,10}-[A-Z0-9]{1,10}$/.test(symbol)) return {symbol, market:'crypto', exchange:'OKX', currency:symbol.split('-').at(-1), type:'crypto', provider:'okx'};
  if (/^KRAKEN:[A-Z0-9]{2,10}\/(USD|USDT|USDC|EUR|JPY|GBP|BTC|ETH|SOL)$/.test(symbol)) return {symbol, market:'crypto', exchange:'KRAKEN', currency:symbol.split('/').at(-1), type:'crypto', provider:'kraken'};
  if (/^[A-Z0-9]{2,20}(USDT|USDC|FDUSD)$/.test(symbol)) return {symbol, market:'crypto', exchange:'BINANCE', currency:symbol.match(/USDT$|USDC$|FDUSD$/)[0], type:'crypto', provider:'binance'};
  if (/^\d{4,5}\.HK$/.test(symbol)) return {symbol, market:'hk', exchange:'HKEX', currency:'HKD', type:'stock', provider:'yahoo'};
  if (/^[A-Z]{3}(?:[A-Z]{3})?=X$/.test(symbol)) return {symbol, market:'forex', exchange:'FX', currency:null, type:'forex', provider:'yahoo'};
  if (/^[A-Z0-9]{1,5}=F$/.test(symbol)) return {symbol, market:'futures', exchange:null, currency:null, type:'futures', provider:'yahoo'};
  if (/^\^[A-Z0-9]{2,10}$/.test(symbol)) return {symbol, market:'indices', exchange:null, currency:null, type:'index', provider:'yahoo'};
  // Only uppercase input is treated as an explicit US ticker, not an English company name.
  if (String(query).trim() === String(query).trim().toUpperCase() && /^[A-Z]{1,8}(?:[.-][A-Z])?$/.test(symbol)) return {symbol, market:'us', exchange:null, currency:'USD', type:'stock', provider:'yahoo'};
  return null;
}
