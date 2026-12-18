#!/usr/bin/env bash
# CI only. The shared React Native workflow template calls this script before Metro starts.
# This repo has no react-native-worklets (quickstart only, no Bundle Mode), so there is nothing to patch.
echo "patch-metro-worklets: nothing to patch in this repo (no worklets)"
