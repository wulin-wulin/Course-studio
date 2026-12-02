"""保留《智能体（Agent）开发》的交付入口。"""

import sys

from export_course_delivery import main


if __name__ == "__main__":
    main([
        "--course-id", "textbook-5f72cad3a189b1a849aef7a8",
        "--graph-id", "edu-agent-development",
        "--ability-course-id", "placeholder-da8e9ef22a13417b",
        "--ability-graph-id", "teacher-ai-literacy-ability",
        "--question-bank-id", "teacher-ai-tools-and-agents-question-bank",
        *sys.argv[1:],
    ])
