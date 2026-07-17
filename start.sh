#!/bin/bash
systemctl --user start monsoon-dashboard.service
echo "Dashboard started. Status:"
systemctl --user status monsoon-dashboard.service --no-pager
