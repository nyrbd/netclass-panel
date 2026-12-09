#!/bin/bash
set -e
cd ~/Downloads/NetClass_New/NetClass

echo "1. Өзгерістерді тексеру..."
git status -s

echo "2. GitHub пен Render-ге жіберу..."
git add .
git commit -m "NetClass update: $(date '+%Y-%m-%d %H:%M')" || echo "Жаңа өзгеріс жоқ"
git push

echo "3. Render-ді тексеру (https://netclass-panel.onrender.com)..."
sleep 5
for path in "/" "/admin" "/men" "/api/state"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "https://netclass-panel.onrender.com$path")
  echo "   $path -> HTTP $code"
done
