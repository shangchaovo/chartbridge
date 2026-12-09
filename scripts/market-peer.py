"""只经 SSH 标准输入输出转发公开行情 GET，无监听端口或账户接口。"""
import base64
import concurrent.futures
import gzip
import json
import re
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request

PATHS = {
    "api.bitget.com": r"/api/v3/market/(?:candles|history-candles|tickers)",
    "api.gateio.ws": r"/api/v4/(?:spot/(?:candlesticks|tickers)|futures/usdt/(?:candlesticks|tickers|contracts/[A-Z0-9_]+))",
    "api.kucoin.com": r"/api/(?:v1/market/candles|ua/v1/market/ticker)",
    "api-futures.kucoin.com": r"/api/v1/(?:kline/query|contracts/[A-Z0-9]+)",
    "query1.finance.yahoo.com": r"/v8/finance/chart/[^/]+",
    "query2.finance.yahoo.com": r"/v8/finance/chart/[^/]+",
    "data-api.binance.vision": r"/api/v3/(?:klines|ticker/(?:24hr|price)|exchangeInfo)",
    "www.binance.com": r"/(?:fapi/v1/(?:klines|ticker/24hr|premiumIndex|fundingRate)|futures/data/(?:openInterestHist|globalLongShortAccountRatio|topLongShortPositionRatio|takerlongshortRatio))",
    "www.deribit.com": r"/api/v2/public/get_volatility_index_data",
    "stablecoins.llama.fi": r"/stablecoincharts/all",
    "cdn.cboe.com": r"/api/global/us_indices/daily_prices/VIX_History\.csv",
    "www.okx.com": r"/api/v5/market/(?:candles|history-candles|ticker)",
    "api.kraken.com": r"/0/public/(?:OHLC|Ticker)",
    "hq.sinajs.cn": r"/rn=\d+&list=[A-Za-z0-9_,.-]+",
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


lock = threading.Lock()


def emit(value):
    with lock:
        print(json.dumps(value, separators=(",", ":")), flush=True)


def perform(job):
    try:
        url = urllib.parse.urlsplit(job["url"])
        if (url.scheme != "https" or url.username or url.password or url.port not in (None, 443)
                or any(re.search("signature|apikey|api_key|listenkey|recvwindow|token|secret", k, re.I)
                       for k in urllib.parse.parse_qs(url.query))
                or not re.fullmatch(PATHS.get(url.hostname, r"(?!)"), url.path)):
            raise ValueError("unsupported public market URL")
        headers = {"Accept": "application/json,text/plain", "User-Agent": "Mozilla/5.0 ChartBridge/0.4"}
        if url.hostname == "hq.sinajs.cn":
            headers["Referer"] = "https://vip.stock.finance.sina.com.cn/"
        req = urllib.request.Request(url.geturl(), headers=headers)
        try:
            response = urllib.request.build_opener(NoRedirect()).open(req, timeout=7)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            stream = gzip.GzipFile(fileobj=response) if response.headers.get("Content-Encoding", "").lower() == "gzip" else response
            body = stream.read(8 * 1024 * 1024 + 1)
            if len(body) > 8 * 1024 * 1024:
                raise ValueError("oversized market response")
            allowed = ("content-type", "date", "x-out-time", "retry-after", "x-mbx-used-weight-1m")
            emit({"id": job["id"], "status": response.status, "body": base64.b64encode(body).decode("ascii"),
                  "headers": {k.lower(): v for k, v in response.headers.items() if k.lower() in allowed}})
    except Exception as exc:
        emit({"id": job.get("id"), "error": type(exc).__name__})


if __name__ == "__main__":
    emit({"ready": True, "system": sys.platform, "heartbeat": True})
    slots = threading.BoundedSemaphore(8)
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        while line := sys.stdin.buffer.readline(8193):
            if len(line) > 8192 or not line.endswith(b"\n"):
                break
            try:
                job = json.loads(line)
            except ValueError:
                break
            if job == {"ping": True}:
                emit({"pong": True})
                continue
            if not isinstance(job, dict) or type(job.get("id")) is not int or not isinstance(job.get("url"), str):
                break
            if not slots.acquire(blocking=False):
                emit({"id": job["id"], "error": "WorkerBusy"})
                continue
            pool.submit(perform, job).add_done_callback(lambda _: slots.release())
