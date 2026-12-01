
const API_BASE = "https://api.nonkyc.io/api/v2";
const MARKET_SYMBOL = "BTCB2_USDT";
const CANDLE_SYMBOL = "BTCB2/USDT";
const CANDLE_RESOLUTION = 60;
const CANDLE_COUNT = 800;

function firstNumber(object, keys) {
  for (const key of keys) {
    const value = Number(object && object[key]);

    if (
      object &&
      object[key] !== undefined &&
      object[key] !== null &&
      Number.isFinite(value)
    ) {
      return value;
    }
  }

  return null;
}

function unwrapTicker(payload) {
  if (Array.isArray(payload)) {
    return payload[0] || {};
  }

  return (
    payload?.ticker ||
    payload?.data?.ticker ||
    payload?.data ||
    payload?.result ||
    payload ||
    {}
  );
}

function unwrapCandles(payload) {
  if (Array.isArray(payload)) {
    return payload;
  }

  // NonKYC candle rows are returned inside the bars property.
  const direct =
    payload?.bars ||
    payload?.data?.bars ||
    payload?.result?.bars ||
    payload?.candles ||
    payload?.data?.candles ||
    payload?.data ||
    payload?.result;

  if (Array.isArray(direct)) {
    return direct;
  }

  // Support parallel array responses.
  const root =
    payload?.data && !Array.isArray(payload.data)
      ? payload.data
      : payload;

  const times = root?.t || root?.time || root?.timestamp;
  const opens = root?.o || root?.open;
  const highs = root?.h || root?.high;
  const lows = root?.l || root?.low;
  const closes = root?.c || root?.close;

  if (
    [times, opens, highs, lows, closes].every(Array.isArray)
  ) {
    return times.map((time, index) => ({
      time,
      open: opens[index],
      high: highs[index],
      low: lows[index],
      close: closes[index]
    }));
  }

  return null;
}

function normalizeCandle(row) {
  if (Array.isArray(row)) {
    return {
      time: row[0],
      open: row[1],
      high: row[2],
      low: row[3],
      close: row[4]
    };
  }

  return {
    time:
      row.time ??
      row.timestamp ??
      row.t ??
      row.openTime ??
      row.open_time,

    open: row.open ?? row.o,
    high: row.high ?? row.h,
    low: row.low ?? row.l,
    close: row.close ?? row.c
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");

    return res.status(405).json({
      success: false,
      error: "Method not allowed"
    });
  }

  res.setHeader(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  res.setHeader(
    "Cache-Control",
    "public, max-age=0, s-maxage=60, stale-while-revalidate=30"
  );

  try {
    const tickerUrl =
      `${API_BASE}/ticker/${MARKET_SYMBOL}`;

    const candlesUrl =
      new URL(`${API_BASE}/market/candles`);

    candlesUrl.searchParams.set(
      "symbol",
      CANDLE_SYMBOL
    );

    candlesUrl.searchParams.set(
      "resolution",
      String(CANDLE_RESOLUTION)
    );

    candlesUrl.searchParams.set(
      "countBack",
      String(CANDLE_COUNT)
    );

    candlesUrl.searchParams.set(
      "firstDataRequest",
      "1"
    );

    const [tickerResponse, candlesResponse] =
      await Promise.all([
        fetch(tickerUrl, {
          headers: {
            Accept: "application/json"
          }
        }),

        fetch(candlesUrl.toString(), {
          headers: {
            Accept: "application/json"
          }
        })
      ]);

    if (!tickerResponse.ok) {
      const details = await tickerResponse.text();

      return res.status(502).json({
        success: false,
        error: "NonKYC ticker request failed",
        details:
          `HTTP ${tickerResponse.status}: ` +
          details.slice(0, 400)
      });
    }

    if (!candlesResponse.ok) {
      const details = await candlesResponse.text();

      return res.status(502).json({
        success: false,
        error: "NonKYC candle request failed",
        details:
          `HTTP ${candlesResponse.status}: ` +
          details.slice(0, 400)
      });
    }

    const tickerPayload =
      await tickerResponse.json();

    const candlesPayload =
      await candlesResponse.json();

    const ticker =
      unwrapTicker(tickerPayload);

    const rawCandles =
      unwrapCandles(candlesPayload);

    if (!rawCandles) {
      return res.status(502).json({
        success: false,
        error:
          "Unexpected NonKYC candle response format",
        details:
          JSON.stringify(candlesPayload).slice(0, 500)
      });
    }

    const candles = rawCandles
      .map(normalizeCandle)
      .map(candle => {
        let time;

        if (
          typeof candle.time === "string" &&
          !/^\d+(\.\d+)?$/.test(candle.time)
        ) {
          time = Date.parse(candle.time);
        } else {
          time = Number(candle.time);
        }

        if (
          time > 0 &&
          time < 100000000000
        ) {
          time *= 1000;
        }

        return {
          time,
          open: Number(candle.open),
          high: Number(candle.high),
          low: Number(candle.low),
          close: Number(candle.close)
        };
      })
      .filter(candle =>
        Number.isFinite(candle.time) &&
        candle.time > 0 &&
        Number.isFinite(candle.open) &&
        candle.open > 0 &&
        Number.isFinite(candle.high) &&
        candle.high > 0 &&
        Number.isFinite(candle.low) &&
        candle.low > 0 &&
        Number.isFinite(candle.close) &&
        candle.close > 0
      )
      .sort((a, b) => a.time - b.time);

    const unique = new Map();

    candles.forEach(candle => {
      unique.set(candle.time, candle);
    });

    const cleanCandles = [...unique.values()];

    if (cleanCandles.length < 100) {
      return res.status(503).json({
        success: false,
        error:
          "NonKYC returned insufficient hourly BTCB2 history",
        details:
          `Received ${cleanCandles.length} valid candles; ` +
          "100 or more are required."
      });
    }

    const lastPrice = firstNumber(ticker, [
      "last",
      "lastPrice",
      "last_price",
      "close",
      "price"
    ]);

    const percentChange24h = firstNumber(ticker, [
      "percentage",
      "changePercent",
      "change_percent",
      "percentChange24h",
      "percent_change_24h",
      "change"
    ]);

    const timestampValue =
      ticker.timestamp ??
      ticker.datetime ??
      ticker.updatedAt ??
      ticker.updated_at;

    let computedAt =
      Date.parse(timestampValue) ||
      Number(timestampValue) ||
      Date.now();

    if (
      computedAt > 0 &&
      computedAt < 100000000000
    ) {
      computedAt *= 1000;
    }

    if (
      !Number.isFinite(lastPrice) ||
      lastPrice <= 0
    ) {
      return res.status(502).json({
        success: false,
        error:
          "NonKYC ticker did not provide a valid BTCB2/USDT last price",
        details:
          JSON.stringify(ticker).slice(0, 500)
      });
    }

    return res.status(200).json({
      success: true,
      source: "NonKYC.io",
      market: MARKET_SYMBOL,

      candles: cleanCandles,

      ticker: {
        lastPrice,
        percentChange24h,
        computedAt
      }
    });

  } catch (error) {
    console.error(
      "BLAKE SENTIMENT NonKYC API error:",
      error
    );

    return res.status(502).json({
      success: false,
      error:
        "Unable to retrieve BTCB2/USDT market data from NonKYC",
      details:
        error.message || "Unknown upstream error"
    });
  }
};
