"""python build_from_plan.py plan.json College.pkt (inside the standalone Plus kit)."""
import argparse
import json
from pathlib import Path
from pkt_agent import generate

if __name__ == '__main__':
    cli=argparse.ArgumentParser(description='Build a Packet Tracer 8.2.2 lab')
    cli.add_argument('plan',type=Path)
    cli.add_argument('output',type=Path)
    args=cli.parse_args()
    if args.output.suffix.lower()!='.pkt':
        cli.error('Output file must end in .pkt')
    generate(json.loads(args.plan.read_text(encoding='utf-8')),args.output)
    print(f'Saved and structurally verified: {args.output}')
