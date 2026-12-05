import cf from "cloudfront";

const crypto = require("crypto");
const tokens = cf.kvs();

function unauthorized() {
  return {
    statusCode: 401,
    headers: {
      "www-authenticate": { value: 'Basic realm="Net Analyzer demo"' },
      "cache-control": { value: "no-store" },
      "content-type": { value: "text/plain; charset=utf-8" },
    },
    body: "A reviewer access code is required.",
  };
}

function readCode(authorization) {
  if (!authorization || authorization.multiValue || typeof authorization.value !== "string") {
    return null;
  }
  const value = authorization.value;
  if (value.length > 256 || !/^Basic [a-z0-9+/]+={0,2}$/i.test(value)) {
    return null;
  }
  const decoded = Buffer.from(value.slice(6), "base64").toString("utf8");
  return /^reviewer:([a-f0-9]{32})\.([a-zA-Z0-9_-]{43})$/.exec(decoded);
}

function equalDigest(actual, expected) {
  if (typeof expected !== "string" || expected.length !== actual.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < actual.length; index++) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

async function handler(event) {
  const request = event.request;
  const code = readCode(request.headers.authorization);
  if (!code) {
    return unauthorized();
  }

  const id = code[1];
  const secret = code[2];
  let token;
  try {
    token = await tokens.get(id, { format: "json" });
  } catch (error) {
    // An absent record or unavailable store must deny access.
    return unauthorized();
  }
  const digest = crypto.createHash("sha256").update(secret).digest("hex");
  if (!token || !equalDigest(digest, token.digest)) {
    return unauthorized();
  }

  delete request.headers.authorization;
  return request;
}
