# Net Analyzer

Net Analyzer shows students in their first networking course how one real request crosses every layer. Pick a source and two destinations, one near and one far. It sends a live HTTPS download to each from an isolated cloud container, captures every packet, and shows where the time went at each layer, from the distance the signal travels up to the HTTP response.

Existing tools each cover part of this. Wireshark shows real packets but is built for experts. ThousandEyes measures live traffic from cloud vantage points, but for network operators, as dashboards and alerts. Classroom simulators teach the layers on a modeled network instead of the real internet. Net Analyzer combines all three: live packets, from a vantage point you can't reach from your laptop, explained layer by layer for a beginner.
