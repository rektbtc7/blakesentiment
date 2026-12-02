const API_BASE = "https://api.coinpaprika.com/v1";
const COIN_ID = "xbt-bitcoin-classic";
const HISTORY_DAYS = 100;

function validNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeHistory(payload) {
  if (!Array.isArray(payload)) return null;

  return payload.map(row => ({
    time: Date.parse(row.timestamp || row.date || row.time || ""),
    price: validNumber(row.price),
    volume24h: validNumber(row.volume_24h)
  })).filter(point =>
    Number.isFinite(point.time) &&
    point.time > 0 &&
    point.price !== null &&
    point.price > 0
  ).sort((a, b) => a.time - b.time);
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=300, stale-while-revalidate=300");

  try {
    const startDate = new Date(Date.now() - HISTORY_DAYS * 86400000)
      .toISOString()
      .slice(0, 10);

    const tickerUrl = `${API_BASE}/tickers/${COIN_ID}?quotes=USD`;
    const historyUrl = new URL(`${API_BASE}/tickers/${COIN_ID}/historical`);
    historyUrl.searchParams.set("start", startDate);
    historyUrl.searchParams.set("interval", "1d");
    historyUrl.searchParams.set("quote", "usd");

    const [tickerResponse, historyResponse] = await Promise.all([
      fetch(tickerUrl, { headers: { Accept: "application/json" } }),
      fetch(historyUrl.toString(), { headers: { Accept: "application/json" } })
    ]);

    if (!tickerResponse.ok) {
      const details = await tickerResponse.text();
      return res.status(502).json({
        success: false,
        error: "CoinPaprika ticker request failed",
        details: `HTTP ${tickerResponse.status}: ${details.slice(0, 350)}`
      });
    }

    if (!historyResponse.ok) {
      const details = await historyResponse.text();
      return res.status(502).json({
        success: false,
        error: "CoinPaprika historical ticker request failed",
        details: `HTTP ${historyResponse.status}: ${details.slice(0, 350)}`
      });
    }

    const [tickerPayload, historyPayload] = await Promise.all([
      tickerResponse.json(),
      historyResponse.json()
    ]);

    const quote = tickerPayload?.quotes?.USD;
    if (!quote) {
      return res.status(502).json({
        success: false,
        error: "CoinPaprika did not return a USD quote",
        details: JSON.stringify(tickerPayload).slice(0, 350)
      });
    }

    const history = normalizeHistory(historyPayload);
    if (!history || history.length < 30) {
      return res.status(503).json({
        success: false,
        error: "CoinPaprika returned insufficient daily history",
        details: `Received ${history ? history.length : 0} valid daily points; 30 are required.`
      });
    }

    return res.status(200).json({
      success: true,
      source: "CoinPaprika",
      coinId: COIN_ID,
      ticker: {
        lastPrice: validNumber(quote.price),
        volume24h: validNumber(quote.volume_24h),
        percentChange15m: validNumber(quote.percent_change_15m),
        percentChange1h: validNumber(quote.percent_change_1h),
        percentChange24h: validNumber(quote.percent_change_24h),
        percentChange7d: validNumber(quote.percent_change_7d),
        athPrice: validNumber(quote.ath_price),
        percentFromAth: validNumber(quote.percent_from_price_ath),
        computedAt: tickerPayload.last_updated || new Date().toISOString()
      },
      history
    });
  } catch (error) {
    console.error("BLAKE SENTIMENT CoinPaprika API error:", error);
    return res.status(502).json({
      success: false,
      error: "Unable to retrieve XBT Bitcoin Classic market data from CoinPaprika",
      details: error.message || "Unknown upstream error"
    });
  }
};
