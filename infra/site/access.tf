resource "aws_cloudfront_key_value_store" "demo_tokens" {
  provider = aws.edge
  name     = "${var.name}-demo-tokens"
  comment  = "Active Net Analyzer reviewer access codes"
}

resource "aws_cloudfront_function" "demo_gate" {
  provider                     = aws.edge
  name                         = "${var.name}-demo-gate"
  runtime                      = "cloudfront-js-2.0"
  publish                      = true
  code                         = file("${path.module}/demo_gate.js")
  key_value_store_associations = [aws_cloudfront_key_value_store.demo_tokens.arn]
}
