from __future__ import annotations

import asyncio
from copy import deepcopy
import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

from src.services.documents.pptx_structure import (
    PPTX_PRO_MODEL,
    PPTX_STRUCTURE_MODEL,
    PptxSlideEvidence,
    plan_pptx_structure,
)


SCHEMA = "pptx-structure-proposal/1.0"


def region(title, first, last, goal):
    return {"title": title, "start_slide": first, "end_slide": last, "learning_goal": goal}


def proposal(**fields):
    return json.dumps({"schema_version": SCHEMA, **fields}, ensure_ascii=False)


class PptxStructureTests(unittest.TestCase):
    def setUp(self):
        self.slides = [
            PptxSlideEvidence(1, "稳定性问题", "建立验收标准", "每次交付都用同一份核对表。"),
            PptxSlideEvidence(2, "教案案例（上）", "给定任务背景", ""),
            PptxSlideEvidence(3, "教案案例（下）", "", "将风险判断转成可复核的交付证据。"),
            PptxSlideEvidence(4, "不收录的隐藏页", "隐藏正文", "隐藏讲稿", hidden=True),
            PptxSlideEvidence(5, "发布前核验", "逐项打开附件", ""),
            PptxSlideEvidence(6, "复盘", "记录本轮失败点", ""),
        ]
        self.rules = [{"title": "任务设计", "start_slide": 1}, {"title": "人工审核", "start_slide": 4}]
        self.first = {
            "course_goal": "设计并核验教学工作流",
            "throughline": "先定义稳定交付，再用人工审核降低错误。",
            "chapters": [
                region("任务设计", 1, 3, "将任务要求改写成可观察的验收条件"),
                region("人工审核", 4, 6, "给交付流程安排核对和复盘"),
            ],
        }
        self.second = {"chapters": [
            {"start_slide": 1, "points": [
                region("确定验收标准", 1, 1, "写出可以逐项检查的标准"),
                region("用教案案例检查标准", 2, 3, "把交付风险对应到实际核验证据"),
            ]},
            {"start_slide": 4, "points": [region("在发布前核验", 4, 6, "明确核验项目和复盘记录")]},
        ]}

    def run_plan(self, responses, **options):
        provider = Mock()
        provider.supports_model.return_value = True
        provider.generate = AsyncMock(side_effect=responses)
        with patch("src.services.documents.structure_llm.ai_router.get_provider", return_value=provider) as router:
            plan = plan_pptx_structure(self.slides, self.rules, **options)
        router.assert_called_once_with(options.get("model", PPTX_STRUCTURE_MODEL))
        return plan, provider

    def test_uses_flash_for_course_and_point_plans_and_keeps_page_evidence(self):
        plan, provider = self.run_plan([proposal(**self.first), proposal(**self.second)], preserve_chapters=True)
        self.assertEqual(plan.model, "deepseek-v4-flash")
        self.assertEqual(plan.warnings, [])
        self.assertEqual(plan.details["course_goal"], self.first["course_goal"])
        self.assertEqual(plan.details["chapters"][0]["points"][1]["end_slide"], 3)
        self.assertEqual(plan.details["chapters"][1]["learning_goal"], "给交付流程安排核对和复盘")
        self.assertEqual(plan.chapters[0]["points"][1], {"title": "用教案案例检查标准", "start_slide": 2})
        self.assertEqual(provider.generate.await_count, 2)
        first, second = [request.args[0] for request in provider.generate.await_args_list]
        self.assertEqual((first.model, second.model), (PPTX_STRUCTURE_MODEL, PPTX_STRUCTURE_MODEL))
        raw = second.messages[0]["content"].split("\n", 1)[1]
        evidence = json.loads(raw)
        self.assertEqual([slide["page"] for slide in evidence["slides"]], list(range(1, 7)))
        self.assertEqual(evidence["slides"][3], {"page": 4, "hidden": True})
        self.assertIn("将风险判断转成可复核的交付证据", raw)
        self.assertEqual(evidence["same_topic_continuations"], [{"start_slide": 2, "end_slide": 3}])
        self.assertIn("不调用工具", first.system_prompt)

    def test_wrong_provider_does_not_receive_any_pptx_data(self):
        provider = Mock()
        provider.supports_model.return_value = False
        provider.generate = AsyncMock()
        with patch("src.services.documents.structure_llm.ai_router.get_provider", return_value=provider):
            plan = plan_pptx_structure(self.slides, self.rules)
        self.assertIsNone(plan.model)
        self.assertIsNone(plan.details)
        self.assertEqual(plan.chapters, self.rules)
        self.assertIn("未配置可用的 deepseek-v4-flash", plan.warnings[0])
        provider.generate.assert_not_called()

    def test_explicit_pro_plans_each_chapter_with_the_requested_model(self):
        chapter_responses = [proposal(chapters=[chapter]) for chapter in self.second["chapters"]]
        plan, provider = self.run_plan([proposal(**self.first), *chapter_responses], model=PPTX_PRO_MODEL)
        self.assertEqual(plan.model, PPTX_PRO_MODEL)
        self.assertEqual([call.args[0].model for call in provider.generate.await_args_list], [PPTX_PRO_MODEL] * 3)

    def test_unnumbered_slides_without_notes_can_be_regrouped_by_flash(self):
        self.slides = [
            PptxSlideEvidence(1, "交付问题", "识别缺失的验收条件", ""),
            PptxSlideEvidence(2, "验收条件", "制定可复核的交付清单", ""),
            PptxSlideEvidence(3, "第一次试验", "按清单运行一次任务", ""),
            PptxSlideEvidence(4, "记录结果", "比较预期结果与实际输出", ""),
        ]
        self.rules = [{"title": "课件", "start_slide": 1}]
        first = proposal(course_goal="验证交付质量", throughline="先确定目标，再执行验证。", chapters=[
            region("定义验收条件", 1, 2, "制定验收清单"),
            region("验证交付结果", 3, 4, "用同一清单验证实际输出"),
        ])
        second = proposal(chapters=[
            {"start_slide": 1, "points": [region("写出交付清单", 1, 2, "制定验收清单")]},
            {"start_slide": 3, "points": [region("检查实际输出", 3, 4, "记录和比较输出")]},
        ])

        plan, provider = self.run_plan([first, second])
        self.assertEqual(plan.model, PPTX_STRUCTURE_MODEL)
        self.assertEqual([chapter["start_slide"] for chapter in plan.chapters], [1, 3])
        payload = provider.generate.await_args_list[1].args[0].messages[0]["content"].split("\n", 1)[1]
        self.assertTrue(all(slide["visible"] and not slide["notes"] for slide in json.loads(payload)["slides"]))

    def test_locked_chapters_and_contiguous_evidence_ranges_are_required(self):
        altered = deepcopy(self.first)
        altered["chapters"][0]["title"] = "换了讲次"
        plan, provider = self.run_plan([proposal(**altered)], preserve_chapters=True)
        self.assertIn("已锁定", plan.warnings[0])
        provider.generate.assert_awaited_once()

        altered = deepcopy(self.second)
        altered["chapters"][0]["points"][1]["end_slide"] = 4
        plan, _ = self.run_plan([proposal(**self.first), proposal(**altered)])
        self.assertEqual(plan.chapters, self.rules)
        self.assertIsNone(plan.details)
        self.assertIn("跨界", plan.warnings[0])

    def test_rejects_dividing_explicit_continuations_and_blank_evidence(self):
        self.slides[1] = PptxSlideEvidence(2, "教案案例（一）——确定输入", "给定任务背景", "")
        self.slides[2] = PptxSlideEvidence(3, "教案案例（二）", "", "核对可交付的结果。")
        altered = deepcopy(self.second)
        points = altered["chapters"][0]["points"]
        points[1]["end_slide"] = 2
        points.append(region("同一案例不应单独拆分", 3, 3, "核对输出"))
        plan, _ = self.run_plan([proposal(**self.first), proposal(**altered)])
        self.assertIn("同一主题的连续页", plan.warnings[0])

        altered = deepcopy(self.second)
        altered["chapters"][1]["points"] = [
            region("不应使用隐藏内容", 4, 4, "描述隐藏内容"),
            region("人工审核", 5, 6, "核对输出"),
        ]
        plan, _ = self.run_plan([proposal(**self.first), proposal(**altered)])
        self.assertIn("没有可读正文或讲稿", plan.warnings[0])

    def test_malformed_model_response_or_timeout_keeps_rules(self):
        plan, _ = self.run_plan([proposal(**self.first), "无法完成 JSON"])
        self.assertIn("JSON", plan.warnings[0])
        self.assertEqual(plan.chapters, self.rules)
        plan.chapters[0]["title"] = "独立副本"
        self.assertEqual(self.rules[0]["title"], "任务设计")

        async def slow(_request):
            await asyncio.sleep(1)

        provider = Mock(supports_model=Mock(return_value=True), generate=AsyncMock(side_effect=slow))
        with patch("src.services.documents.structure_llm.ai_router.get_provider", return_value=provider):
            plan = plan_pptx_structure(self.slides, self.rules, timeout_seconds=0.01)
        self.assertIn("处理超时", plan.warnings[0])
        self.assertEqual(plan.chapters, self.rules)
        provider.generate.assert_awaited_once()

    def test_input_budget_keeps_all_page_numbers_when_clipping(self):
        self.slides = [
            PptxSlideEvidence(page, f"第{page}页", "正文包含长段落。" * 500, "讲稿给出案例。" * 500)
            for page in range(1, 7)
        ]
        with patch("src.services.documents.structure_llm._max_input_chars", return_value=4_000):
            plan, provider = self.run_plan([proposal(**self.first), proposal(**self.second)])
        self.assertEqual(plan.model, PPTX_STRUCTURE_MODEL)
        for call in provider.generate.await_args_list:
            payload = call.args[0].messages[0]["content"].split("\n", 1)[1]
            self.assertLessEqual(len(payload), 4_000)
            self.assertEqual([slide["page"] for slide in json.loads(payload)["slides"]], list(range(1, 7)))


if __name__ == "__main__":
    unittest.main()
