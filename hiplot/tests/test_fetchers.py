# Copyright (c) Facebook, Inc. and its affiliates.
# This source code is licensed under the MIT license found in the
# LICENSE file in the root directory of this source tree.

import json
import shutil
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from .. import experiment as exp
from ..fetchers import MultipleFetcher, get_fetchers, load_csv, load_demo, load_json, load_xps_with_fetchers
from ..fetchers_demo import README_DEMOS


def test_fetcher_demo() -> None:
    xp = load_demo("demo")
    xp.validate()
    assert xp.datapoints
    with pytest.raises(exp.ExperimentFetcherDoesntApply):
        load_demo("something_else")


def test_fetcher_demo_is_deterministic() -> None:
    def counts_by_color(xp: exp.Experiment) -> Counter[exp.DisplayableType | None]:
        return Counter(dp.values.get("c") for dp in xp.datapoints)

    xp1 = load_demo("demo")
    xp2 = load_demo("demo")
    assert len(xp1.datapoints) == len(xp2.datapoints)
    assert counts_by_color(xp1) == counts_by_color(xp2)


def test_fetcher_csv() -> None:
    xp = load_csv(str(Path(Path(__file__).parent, "nutrients.csv")))
    xp.validate()
    assert xp.datapoints
    assert len(xp.datapoints) == 7637
    with pytest.raises(exp.ExperimentFetcherDoesntApply):
        load_csv("something_else")
    with pytest.raises(exp.ExperimentFetcherDoesntApply):
        load_csv("file_does_not_exist.csv")


def test_fetcher_json() -> None:
    dirpath = tempfile.mkdtemp()
    try:
        json_path = dirpath + "/xp.json"
        with Path(json_path).open("w+", encoding="utf-8") as tmpf:
            json.dump(
                [{"id": 1, "metric": 1.0, "param": "abc"}, {"id": 2, "metric": 1.0, "param": "abc", "option": "def"}],
                tmpf,
            )
        xp = load_json(json_path)
        xp.validate()
        assert xp.datapoints
        assert len(xp.datapoints) == 2
    finally:
        shutil.rmtree(dirpath)


def test_fetcher_json_doesnt_apply() -> None:
    with pytest.raises(exp.ExperimentFetcherDoesntApply):
        load_json("something_else")


def test_demo_from_readme() -> None:
    for k, v in README_DEMOS.items():
        print(k)
        v().validate()._asdict()


def test_fetcher_multi_get_uri_length() -> None:
    test_string = r"""multi://{
"test1": "test2"
}
xp2"""
    f = MultipleFetcher([])
    eof = f.get_uri_length(test_string)
    assert test_string[eof:] == "\nxp2"


def test_multilines() -> None:
    test_uri = r"""demo
multi://{
"xp1": "demo",
"xp2": "demo"
}
demo
"""
    fetchers = get_fetchers([])
    assert len(load_xps_with_fetchers(fetchers, test_uri)) == 3


def test_demos_loaded_at_once_hold_the_same_data() -> None:
    def loaded(_: int) -> list[tuple[exp.DisplayableType, exp.DisplayableType]]:
        return [(dp.values["lr"], dp.values["exp_metric"]) for dp in load_demo("demo").datapoints]

    # The server loads experiments on a thread per request.
    interval = sys.getswitchinterval()
    sys.setswitchinterval(1e-6)
    try:
        with ThreadPoolExecutor(8) as pool:
            demos = list(pool.map(loaded, range(16)))
    finally:
        sys.setswitchinterval(interval)
    assert all(demo == demos[0] for demo in demos)
