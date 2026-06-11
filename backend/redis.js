const redis = require("redis");
require("dotenv").config();

// Connection URL comes from the environment; falls back to a local instance.
const redisClient = redis.createClient({
  url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
});

redisClient.on("error", (err) => console.log("Redis Client Error:", err.message));

// Catch the initial connection failure so a missing Redis logs a clear message
// instead of crashing the process with an unhandled promise rejection.
redisClient.connect().catch((err) =>
  console.log("Could not connect to Redis:", err.message)
);

module.exports = redisClient;
