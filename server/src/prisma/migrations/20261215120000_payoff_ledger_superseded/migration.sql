-- 作者撤回的伏笔规划不再借用 failed，改用独立状态区分「规划已撤回」与「正文执行失败」。
ALTER TYPE "PayoffLedgerStatus" ADD VALUE IF NOT EXISTS 'superseded';
