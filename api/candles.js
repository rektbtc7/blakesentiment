
const COIN_ID = "btcb2-bitcoin-blake2b";
const API_BASE = "https://api.coinpaprika.com/v1";

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader(
    "Cache-Control",
    "public, max-age=0, s-maxage=300, stale-while-revalidate=60"
  );

  try {
    const startDate = new Date(Date.now() - 45 * 86400000)
      .toISOString()
      .slice(0, 10);

    const tickerUrl = `${API_BASE}/tickers/${COIN_ID}`;
    const historyUrl =
      `${API_BASE}/tickers/${COIN_ID}/historical` +
      `?start=${encodeURIComponent(startDate)}&interval=1d&quote=usd&limit=60`;

    const [tickerResponse, historyResponse] = await Promise.all([
      fetch(tickerUrl, { headers: { Accept: "application/json" } }),
      fetch(historyUrl, { headers: { Accept: "application/json" } })
    ]);

    if (!tickerResponse.ok) {
      const details = await tickerResponse.text();
      return res.status(502).json({
        success: false,
        error: "CoinPaprika ticker request failed",
        details: `HTTP ${tickerResponse.status}: ${details.slice(0, 500)}`
      });
    }

    if (!historyResponse.ok) {
      const details = await historyResponse.text();
      return res.status(502).json({
        success: false,
        error: "CoinPaprika historical data request failed",
        details: `HTTP ${historyResponse.status}: ${details.slice(0, 500)}`
      });
    }

    const tickerData = await tickerResponse.json();
    const historyData = await historyResponse.json();
    const usd = tickerData?.quotes?.USD;

    if (!usd || !Array.isArray(historyData)) {
      return res.status(502).json({
        success: false,
        error: "Unexpected CoinPaprika response format"
      });
    }

    const candles = historyData
      .map(point => {
        const price = Number(point.price);
        const volume = Number(point.volume_24h);
        const time = Date.parse(point.timestamp);

        return {
          time,
          open: price,
          high: price,
          low: price,
          close: price,
          volume
        };
      })
      .filter(candle =>
        Number.isFinite(candle.time) &&
        Number.isFinite(candle.close) &&
        candle.close > 0 &&
        Number.isFinite(candle.volume) &&
        candle.volume >= 0
      )
      .sort((a, b) => a.time - b.time);

    const uniqueCandles = [];
    const seenTimes = new Set();

    for (const candle of candles) {
      if (!seenTimes.has(candle.time)) {
        seenTimes.add(candle.time);
        uniqueCandles.push(candle);
      }
    }

    if (uniqueCandles.length < 10) {
      return res.status(503).json({
        success: false,
        error: "CoinPaprika has not supplied enough BTCB2 daily history",
        details: `Received ${uniqueCandles.length} daily points; at least 10 are required.`
      });
    }

    const currentPrice = Number(usd.price);
    const currentVolume = Number(usd.volume_24h);
    const change24h = Number(usd.percent_change_24h);
    const computedAt = Date.parse(tickerData.last_updated) || Date.now();

    if (
      !Number.isFinite(currentPrice) ||
      currentPrice <= 0 ||
      !Number.isFinite(currentVolume) ||
      currentVolume < 0
    ) {
      return res.status(502).json({
        success: false,
        error: "CoinPaprika returned invalid current market values"
      });
    }

    return res.status(200).json({
      success: true,
      source: "CoinPaprika",
      coinId: COIN_ID,
      candles: uniqueCandles,
      ticker: {
        quoteVolume24h: currentVolume,
        lastPrice: currentPrice,
        percentChange24h: Number.isFinite(change24h) ? change24h : null,
        computedAt
      }
    });
  } catch (error) {
    console.error("BLAKE SENTIMENT CoinPaprika API error:", error);
    return res.status(502).json({
      success: false,
      error: "Unable to connect to CoinPaprika",
      details: error.message || "Unknown upstream connection error"
    });
  }
};
